#if canImport(UIKit)
import XCTest
@testable import REPPY

private func nativeSnapshotFixture() throws -> AppData { try TestFixtures.load() }

private final class MemorySessionVault: SessionVault {
    var session: AuthSession?
    func read() throws -> AuthSession? { session }
    func save(_ value: AuthSession?) throws { session = value }
}

private final class NativeHTTPStub: URLProtocol {
    private let loadingLock = NSLock()
    private var stopped = false
    private var cancellation: (() -> Void)?
    private final class HandlerState: @unchecked Sendable {
        let lock = NSLock()
        var handler: ((NativeHTTPStub) -> Void)?
    }
    private static let state = HandlerState()
    static func configure(_ next: ((NativeHTTPStub) -> Void)?) { state.lock.lock(); defer { state.lock.unlock() }; state.handler = next }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.state.lock.lock(); let handle = Self.state.handler; Self.state.lock.unlock()
        if let handle { handle(self) } else { fail(URLError(.unsupportedURL)) }
    }
    override func stopLoading() { loadingLock.lock(); stopped = true; let action = cancellation; loadingLock.unlock(); action?() }
    func onCancellation(_ action: @escaping () -> Void) { loadingLock.lock(); cancellation = action; loadingLock.unlock() }
    func respond(_ value: Any, status: Int = 200, headers: [String: String] = [:]) {
        loadingLock.lock(); let stopped = stopped; loadingLock.unlock(); guard !stopped else { return }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers.merging(["Content-Type": "application/json"]) { _, value in value })!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: value))
        client?.urlProtocolDidFinishLoading(self)
    }
    func fail(_ error: Error) { client?.urlProtocol(self, didFailWithError: error) }
    var body: [String: Any] {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(contentsOf: buffer.prefix(count)) }
        }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }
}

private final class SnapshotTestServer {
    private let lock = NSLock()
    private let responses: [String: Any]
    private var held: [(NativeHTTPStub, Any)] = []
    private var holding = true
    private var cancellations = 0
    private var onFirstRequest: (() -> Void)?
    init(data: AppData, onFirstRequest: @escaping () -> Void) throws {
        func json<T: Encodable>(_ value: T) throws -> Any { try JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) }
        responses = try [
            "/rest/v1/students": json(data.students), "/rest/v1/profiles": json(data.profiles),
            "/rest/v1/trainer_student_relationships": json(data.relationships),
            "/rest/v1/assignments": json(data.assignments), "/rest/v1/workout_sessions": json(data.sessions),
            "/rest/v1/set_results": json(data.results), "/rest/v1/exercise_definitions": json(data.definitions),
            "/rest/v1/rpc/get_trainer_subscription_entries": json(data.subscriptions),
        ]
        self.onFirstRequest = onFirstRequest
    }
    var cancelledRequests: Int { lock.lock(); defer { lock.unlock() }; return cancellations }
    func handle(_ stub: NativeHTTPStub) {
        lock.lock()
        guard let response = responses[stub.request.url?.path ?? ""] else { lock.unlock(); stub.fail(URLError(.unsupportedURL)); return }
        let first = onFirstRequest; onFirstRequest = nil
        if holding {
            held.append((stub, response)); stub.onCancellation { [weak self] in self?.recordCancellation() }
            lock.unlock(); first?()
        } else { lock.unlock(); stub.respond(response) }
    }
    private func recordCancellation() { lock.lock(); cancellations += 1; lock.unlock() }
    func release() { lock.lock(); holding = false; let requests = held; held = []; lock.unlock(); for (stub, response) in requests { stub.respond(response) } }
}

private final class StartTestServer {
    private let lock = NSLock()
    private var failRead = true
    private let snapshot: Any
    private var firstSnapshot: Any?
    private var missingSets = false
    private let results: Any
    init(session: WorkoutSession, results: [SetResult], failRead: Bool = true, first: WorkoutSession? = nil, missingSets: Bool = false) throws {
        self.missingSets = missingSets
        firstSnapshot = try first.map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) }
        self.failRead = failRead
        snapshot = try JSONSerialization.jsonObject(with: JSONEncoder().encode(session))
        self.results = try JSONSerialization.jsonObject(with: JSONEncoder().encode(results))
    }
    func handle(_ stub: NativeHTTPStub) {
        if stub.request.url?.path == "/rest/v1/workout_sessions" {
            lock.lock(); let response = firstSnapshot ?? snapshot; firstSnapshot = nil; lock.unlock()
            stub.respond([response]); return
        }
        if stub.request.url?.path == "/rest/v1/rpc/start_workout_session_with_id" {
            lock.lock(); missingSets = false; lock.unlock()
            stub.respond(snapshot); return
        }
        if stub.request.url?.path == "/rest/v1/set_results" {
            lock.lock(); let failing = failRead; failRead = false; let missing = missingSets; lock.unlock()
            if failing { stub.fail(URLError(.networkConnectionLost)) } else { stub.respond(missing ? [] : results) }
            return
        }
        stub.fail(URLError(.unsupportedURL))
    }
}

private final class NotesTestServer {
    private let lock = NSLock()
    private var writes: [[String: Any]] = []
    private var tokens: [String] = []
    private var remote: [String: Any]?
    private var loseResponse = false
    private var rejectWrite = false
    private var held: NativeHTTPStub?
    private var onHeldWrite: (() -> Void)?
    func setRemote(_ value: [String: Any]?) { lock.lock(); defer { lock.unlock() }; remote = value }
    func loseNextResponse() { lock.lock(); defer { lock.unlock() }; loseResponse = true }
    func conflictNextWrite() { lock.lock(); defer { lock.unlock() }; rejectWrite = true }
    func holdNextWrite(_ action: @escaping () -> Void) { lock.lock(); defer { lock.unlock() }; onHeldWrite = action }
    var recordedWrites: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return writes }
    var recordedTokens: [String] { lock.lock(); defer { lock.unlock() }; return tokens }
    func releaseWrite() {
        lock.lock(); let request = held; held = nil; let response = remote; lock.unlock()
        request?.respond(response.map { [$0] } ?? [])
    }
    func handle(_ stub: NativeHTTPStub) {
        lock.lock(); defer { lock.unlock() }
        guard stub.request.url?.host == "native-tests.supabase.co" else { stub.fail(URLError(.unsupportedURL)); return }
        if stub.request.url?.path == "/rest/v1/trainer_notes" { stub.respond(remote.map { [$0] } ?? []); return }
        guard stub.request.url?.path == "/rest/v1/rpc/save_trainer_note" else { stub.fail(URLError(.unsupportedURL)); return }
        let body = stub.body; writes.append(body); tokens.append(stub.request.value(forHTTPHeaderField: "Authorization") ?? "")
        if rejectWrite { rejectWrite = false; stub.respond(["code": "40001"], status: 409); return }
        if remote?["mutation_id"] as? String != body["p_mutation_id"] as? String {
            remote = ["note_date": body["p_note_date"]!, "content": body["p_content"]!, "revision": (body["p_expected_revision"] as? Int ?? 0) + 1, "mutation_id": body["p_mutation_id"]!]
        }
        if let onHeldWrite { self.onHeldWrite = nil; held = stub; onHeldWrite(); return }
        if loseResponse { loseResponse = false; stub.fail(URLError(.networkConnectionLost)); return }
        stub.respond(remote.map { [$0] } ?? [])
    }
}

@MainActor final class NativeAccountTests: XCTestCase {
    func testWebRevisionOnlyDiscardsAnIdenticalDraft() throws {
        let data = try nativeSnapshotFixture()
        var session = try XCTUnwrap(data.sessions.first { data.sessionResults($0.id).count > 1 })
        session.completed_at = nil
        let results = data.sessionResults(session.id)
        var draft = SessionDraft(session: session, workout: session.workout_snapshot, results: results.reversed())
        session.revision += 1
        XCTAssertTrue(draft.matches(session, results: results))
        XCTAssertFalse(draft.matches(session, results: Array(results.dropLast())))
        draft.results[0].actual_reps += 1
        XCTAssertFalse(draft.matches(session, results: results))
        draft.results = results
        draft.workout.name += "!"
        XCTAssertFalse(draft.matches(session, results: results))
    }

    func testDiagnosticExportCorrelatesFailureWithoutLoggingPayloadOrToken() async throws {
        let serverID = UUID().uuidString.lowercased()
        NativeHTTPStub.configure { stub in
            XCTAssertTrue(stub.request.value(forHTTPHeaderField: "x-client-info")?.contains(" request/") == true)
            stub.respond(["code": "internal_error", "message": "private-person@example.com bearer-secret"], status: 503, headers: ["x-reppy-operation-id": serverID])
        }
        defer { NativeHTTPStub.configure(nil) }
        let configuration = URLSessionConfiguration.ephemeral; configuration.protocolClasses = [NativeHTTPStub.self]
        let transport = URLSession(configuration: configuration); defer { transport.invalidateAndCancel() }
        let api = SupabaseAPI(configuration: AppConfiguration(url: URL(string: "https://example.com")!, key: "sb_publishable_test"), transport: transport, vault: MemorySessionVault())
        do { _ = try await api.request("functions/v1/telegram-auth", authenticated: false); XCTFail("Expected server failure") } catch { }
        let file = try ActivityLog.export(); defer { try? FileManager.default.removeItem(at: file) }
        let bytes = try Data(contentsOf: file)
        let text = String(decoding: bytes, as: UTF8.self)
        XCTAssertFalse(text.contains("private-person")); XCTAssertFalse(text.contains("bearer-secret")); XCTAssertFalse(text.contains("https://example.com"))
        let report = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        let operations = try XCTUnwrap(report["operations"] as? [[String: Any]])
        let event = try XCTUnwrap(operations.last { $0["requestId"] as? String == serverID })
        XCTAssertEqual(event["requestId"] as? String, serverID); XCTAssertEqual(event["status"] as? Int, 503)
        XCTAssertEqual(event["outcome"] as? String, "error"); XCTAssertNotNil(event["operationId"])
        XCTAssertEqual(report["release"] as? String, ActivityLog.release)
    }

    func testProgressCacheInvalidatesOnNestedChangesAndAccountReset() throws {
        let store = AppStore(configuration: nil, observeChanges: false)
        store.data = try TestFixtures.load()
        let session = try XCTUnwrap(store.data.sessions.first { $0.completed_at != nil })
        let assignment = try XCTUnwrap(store.data.assignments.first { $0.id == session.assignment_id })
        let scope: Set<String> = [assignment.relationship_id]
        let initial = store.progressGroups(relationshipIDs: scope)
        XCTAssertFalse(initial.isEmpty)
        XCTAssertEqual(store.progressGroups(relationshipIDs: scope).map(\.id), initial.map(\.id))
        XCTAssertTrue(store.progressGroups(relationshipIDs: ["another-student"]).isEmpty)
        store.data.results.removeAll()
        XCTAssertTrue(store.progressGroups(relationshipIDs: scope).isEmpty)
        store.data = try TestFixtures.load()
        XCTAssertFalse(store.progressGroups(relationshipIDs: scope).isEmpty)
        store.data = AppData()
        XCTAssertTrue(store.progressGroups(relationshipIDs: scope).isEmpty)
    }
    private let day = "2035-05-17"
    private func session(_ account: String) -> AuthSession {
        AuthSession(access_token: "test-access-" + account, refresh_token: "test-refresh", expires_at: Date().timeIntervalSince1970 + 3600, user: .init(id: account))
    }
    private func fixture(_ server: NotesTestServer) throws -> (AppStore, NotesStore, String, URLSession) {
        let account = "native-test-" + UUID().uuidString.lowercased()
        let configuration = URLSessionConfiguration.ephemeral; configuration.protocolClasses = [NativeHTTPStub.self]
        let transport = URLSession(configuration: configuration)
        NativeHTTPStub.configure(server.handle)
        let store = AppStore(configuration: AppConfiguration(url: URL(string: "https://native-tests.supabase.co")!, key: "sb_publishable_test"), transport: transport, vault: MemorySessionVault(), observeChanges: false)
        store.profile = Profile(id: account, role: .trainer, display_name: "Transport test")
        try store.api!.accept(session(account))
        return (store, NotesStore(observeChanges: false), account, transport)
    }
    private func cleanup(_ notes: NotesStore, _ account: String, _ transport: URLSession) {
        notes.stop(); transport.invalidateAndCancel(); NativeHTTPStub.configure(nil)
        try? DraftStorage.remove(account: account, key: "personal-notes")
        try? DraftStorage.remove(account: account, key: "notes-range")
    }
    func testRecoveryReadsOnlyAndKeepsDraftAcrossRepeatedFailure() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        let key = "definition:new"
        defer {
            try? DraftStorage.remove(account: account, key: key)
            cleanup(notes, account, transport)
        }
        try DraftStorage.save("Тяга с полотенцем", account: account, key: key)
        store.present(URLError(.networkConnectionLost))
        NativeHTTPStub.configure { stub in
            XCTAssertEqual(stub.request.httpMethod, "GET")
            stub.fail(URLError(.notConnectedToInternet))
        }
        await store.reload()
        XCTAssertNotNil(store.error)
        XCTAssertEqual(try DraftStorage.load(account: account, key: key) as String?, "Тяга с полотенцем")

        let sample = try nativeSnapshotFixture()
        let server = try SnapshotTestServer(data: sample) {}
        server.release()
        NativeHTTPStub.configure { stub in
            XCTAssertEqual(stub.request.httpMethod, "GET")
            server.handle(stub)
        }
        await store.reload()
        XCTAssertNil(store.error)
        XCTAssertEqual(store.data.subscriptions.count, sample.subscriptions.count)
        XCTAssertEqual(try DraftStorage.load(account: account, key: key) as String?, "Тяга с полотенцем")
    }

    func testCompletedCorrectionAcknowledgesIdenticalServerSnapshotAfterConflict() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        defer { cleanup(notes, account, transport) }
        let source = try nativeSnapshotFixture()
        let previous = try XCTUnwrap(source.sessions.first { session in
            session.completed_at != nil && !source.sessionResults(session.id).isEmpty &&
                WorkoutExecution.validate(sessionID: session.id, workout: session.workout_snapshot, results: source.sessionResults(session.id))
        })
        let original = source.sessionResults(previous.id)
        var corrected = original
        WorkoutExecution.setActualAmount(37, result: &corrected[0], editingHistory: true)
        var remote = previous
        remote.revision += 1
        let server = try StartTestServer(session: remote, results: corrected, failRead: false)
        NativeHTTPStub.configure { stub in
            if stub.request.url?.path == "/rest/v1/rpc/save_session_progress" {
                XCTAssertEqual(stub.request.httpMethod, "POST")
                XCTAssertEqual(stub.body["p_expected_revision"] as? Int, previous.revision)
                stub.respond(["code": "40001"], status: 409)
                return
            }
            XCTAssertEqual(stub.request.httpMethod, "GET")
            server.handle(stub)
        }
        store.data = source
        try await store.saveProgress(previous, workout: previous.workout_snapshot, results: corrected, baseResults: original)
        XCTAssertEqual(store.data.sessions.first { $0.id == previous.id }?.completed_at, previous.completed_at)
        XCTAssertEqual(store.data.sessions.first { $0.id == previous.id }?.revision, remote.revision)
        XCTAssertEqual(store.data.sessionResults(previous.id).sorted { $0.id < $1.id }, corrected.sorted { $0.id < $1.id })
        XCTAssertTrue(corrected[0].completed)

        // Divergent history and stale active editors must still report a conflict.
        var divergent = corrected
        WorkoutExecution.setActualAmount(38, result: &divergent[0], editingHistory: true)
        do {
            try await store.saveProgress(previous, workout: previous.workout_snapshot, results: divergent, baseResults: original)
            XCTFail("Expected divergent completed history to conflict")
        } catch { XCTAssertEqual(error as? APIError, .conflict) }
        var active = previous
        active.completed_at = nil
        do {
            try await store.saveProgress(active, workout: previous.workout_snapshot, results: corrected, baseResults: original)
            XCTFail("Expected an active editor to reject a remotely completed session")
        } catch { XCTAssertEqual(error as? APIError, .conflict) }
        XCTAssertEqual(store.data.sessions.first { $0.id == previous.id }?.completed_at, previous.completed_at)
        XCTAssertEqual(store.data.sessionResults(previous.id).sorted { $0.id < $1.id }, corrected.sorted { $0.id < $1.id })
    }

    func testContinuingWebWorkoutReadsLatestResultsWithoutWriting() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        defer { cleanup(notes, account, transport) }
        let source = try nativeSnapshotFixture()
        let assignment = try XCTUnwrap(source.assignments.first { $0.status == "assigned" && !$0.workout_snapshot.exercises.isEmpty })
        let cached = WorkoutSession(id: "web-session", assignment_id: assignment.id, workout_snapshot: assignment.workout_snapshot,
            recorded_by_role: .trainer, started_at: ReppyDate.timestamp(), completed_at: nil, mood: nil, comment: nil, charge_status: nil, revision: 1)
        store.data.sessions = [cached]
        var current = cached
        current.revision = 2
        var results = WorkoutExecution.initialResults(sessionID: cached.id, workout: cached.workout_snapshot)
        results[0].actual_weight = 37.5
        // The web advances the revision between the first session read and the results read.
        let server = try StartTestServer(session: current, results: results, failRead: false, first: cached)
        NativeHTTPStub.configure { stub in
            XCTAssertEqual(stub.request.httpMethod, "GET")
            server.handle(stub)
        }
        let id = try await store.startSession(assignment)
        XCTAssertEqual(id, cached.id)
        XCTAssertEqual(store.data.session(for: assignment.id)?.revision, 2)
        XCTAssertEqual(store.data.sessionResults(id), results)
    }

    func testSavingAndReopeningNoSetsDoesNotTriggerRepair() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        defer { cleanup(notes, account, transport) }
        let source = try nativeSnapshotFixture()
        var assignment = try XCTUnwrap(source.assignments.first { $0.status == "assigned" })
        var exercise = try XCTUnwrap(assignment.workout_snapshot.exercises.first)
        exercise.plannedSets = [SetPlan(targetReps: 0, targetWeight: 75.5)]
        assignment.workout_snapshot.exercises = [exercise]
        let active = WorkoutSession(id: "web-session", assignment_id: assignment.id, workout_snapshot: assignment.workout_snapshot,
            recorded_by_role: .trainer, started_at: ReppyDate.timestamp(), completed_at: nil, mood: nil, comment: nil, charge_status: nil, revision: 1)
        store.data.sessions = [active]
        store.data.results = WorkoutExecution.initialResults(sessionID: active.id, workout: active.workout_snapshot)
        var saved = active
        saved.revision += 1
        saved.workout_snapshot.exercises[0].plannedSets = []
        let response = try JSONSerialization.jsonObject(with: JSONEncoder().encode(saved))
        NativeHTTPStub.configure { stub in
            XCTAssertEqual(stub.request.url?.path, "/rest/v1/rpc/save_session_progress")
            let body = stub.body
            let workout = body["p_workout_snapshot"] as? [String: Any]
            let exercises = workout?["exercises"] as? [[String: Any]]
            XCTAssertEqual((exercises?.first?["plannedSets"] as? [Any])?.count, 0)
            XCTAssertEqual((body["p_results"] as? [Any])?.count, 0)
            stub.respond(response)
        }
        try await store.saveProgress(active, workout: saved.workout_snapshot, results: [])
        XCTAssertTrue(store.data.sessionResults(active.id).isEmpty)
        let server = try StartTestServer(session: saved, results: [], failRead: false)
        NativeHTTPStub.configure { stub in
            XCTAssertEqual(stub.request.httpMethod, "GET")
            server.handle(stub)
        }
        let id = try await store.startSession(assignment)
        XCTAssertEqual(store.data.session(for: assignment.id)?.workout_snapshot, saved.workout_snapshot)
        XCTAssertTrue(store.data.sessionResults(id).isEmpty)
    }

    func testContinuingWebWorkoutRepairsMissingSetsThroughStartOnly() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        defer { cleanup(notes, account, transport) }
        let source = try nativeSnapshotFixture()
        let assignment = try XCTUnwrap(source.assignments.first { $0.status == "assigned" && !$0.workout_snapshot.exercises.isEmpty })
        let active = WorkoutSession(id: "web-session", assignment_id: assignment.id, workout_snapshot: assignment.workout_snapshot,
            recorded_by_role: .trainer, started_at: ReppyDate.timestamp(), completed_at: nil, mood: nil, comment: nil, charge_status: nil, revision: 1)
        store.data.sessions = [active]
        var recovered = WorkoutExecution.initialResults(sessionID: active.id, workout: active.workout_snapshot)
        recovered[0].actual_weight = 37.5
        let server = try StartTestServer(session: active, results: recovered, failRead: false, missingSets: true)
        NativeHTTPStub.configure { stub in
            if stub.request.httpMethod != "GET" { XCTAssertEqual(stub.request.url?.path, "/rest/v1/rpc/start_workout_session_with_id") }
            server.handle(stub)
        }
        let id = try await store.startSession(assignment)
        XCTAssertEqual(id, active.id)
        XCTAssertEqual(store.data.sessionResults(id), recovered)
    }

    func testStartingSessionInstallsSnapshotAndResultsTogetherAfterAReadFailure() async throws {
        let source = try nativeSnapshotFixture()
        let assignment = try XCTUnwrap(source.assignments.first { $0.status == "assigned" && !$0.workout_snapshot.exercises.isEmpty })
        let saved = WorkoutSession(id: "canonical-session", assignment_id: assignment.id, workout_snapshot: assignment.workout_snapshot,
            recorded_by_role: .student, started_at: ReppyDate.timestamp(), completed_at: nil, mood: nil, comment: nil, charge_status: nil, revision: 7)
        var recorded = WorkoutExecution.initialResults(sessionID: saved.id, workout: saved.workout_snapshot)
        recorded[0].completed = true; recorded[0].actual_reps = 22
        let server = try StartTestServer(session: saved, results: recorded)
        let account = "native-start-" + UUID().uuidString.lowercased()
        let configuration = URLSessionConfiguration.ephemeral; configuration.protocolClasses = [NativeHTTPStub.self]
        let transport = URLSession(configuration: configuration)
        NativeHTTPStub.configure(server.handle)
        let store = AppStore(configuration: AppConfiguration(url: URL(string: "https://native-tests.supabase.co")!, key: "sb_publishable_test"), transport: transport, vault: MemorySessionVault(), observeChanges: false)
        store.profile = Profile(id: account, role: .trainer, display_name: "Start test")
        try store.api!.accept(session(account))
        defer {
            transport.invalidateAndCancel(); NativeHTTPStub.configure(nil)
            try? DraftStorage.remove(account: account, key: "session-start:" + assignment.id)
        }
        do { _ = try await store.startSession(assignment); XCTFail("Expected a result read failure") } catch { }
        XCTAssertTrue(store.data.sessions.isEmpty)
        XCTAssertTrue(store.data.results.isEmpty)
        let id = try await store.startSession(assignment)
        XCTAssertEqual(id, saved.id)
        XCTAssertEqual(store.data.sessions.first?.id, saved.id)
        XCTAssertEqual(store.data.sessionResults(id), recorded)
    }
    func testKeychainRoundTripUsesAnIsolatedService() throws {
        let vault = SessionKeychain(service: "app.reppy.tests." + UUID().uuidString)
        defer { try? vault.save(nil) }
        XCTAssertNil(try vault.read())
        try vault.save(session("keychain-test"))
        XCTAssertEqual(try vault.read()?.user.id, "keychain-test")
        try vault.save(nil); XCTAssertNil(try vault.read())
    }
    func testRealtimeBurstDoesNotCancelSnapshotOrLeaveExercisesEmpty() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        defer { store.background(); cleanup(notes, account, transport) }
        let sample = try nativeSnapshotFixture(), started = expectation(description: "snapshot started")
        let server = try SnapshotTestServer(data: sample) { started.fulfill() }
        NativeHTTPStub.configure(server.handle)
        store.requestRefresh(); await fulfillment(of: [started], timeout: 3)
        store.requestRefresh(); store.requestRefresh()
        try await Task.sleep(for: .milliseconds(450))
        XCTAssertEqual(server.cancelledRequests, 0)
        server.release()
        for _ in 0..<100 { if !store.data.definitions.isEmpty { break }; try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(store.data.definitions.count, sample.definitions.count)
        XCTAssertEqual(store.data.sessions.count, sample.sessions.count)
        XCTAssertEqual(store.data.results.count, sample.results.count)
        XCTAssertNil(store.error)
    }
    func testBackgroundCancellationRecoversOnForegroundWithoutErrorBanner() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        defer { store.background(); cleanup(notes, account, transport) }
        let sample = try nativeSnapshotFixture(), started = expectation(description: "snapshot started")
        let server = try SnapshotTestServer(data: sample) { started.fulfill() }
        NativeHTTPStub.configure(server.handle)
        store.requestRefresh(); await fulfillment(of: [started], timeout: 3)
        store.background(); server.release()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertNil(store.error)
        await store.foreground()
        for _ in 0..<100 { if !store.data.definitions.isEmpty { break }; try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(store.data.definitions.count, sample.definitions.count)
        XCTAssertEqual(store.data.assignments.count, sample.assignments.count)
        XCTAssertNil(store.error)
    }
    func testOldNotebookCannotWriteUsingAnotherAccountOrAfterStop() async throws {
        let server = NotesTestServer(); let (store, notes, account, transport) = try fixture(server)
        defer { cleanup(notes, account, transport) }
        await notes.start(store: store); notes.edit(day, "Private account A text")
        try store.api!.accept(session("account-B"))
        XCTAssertFalse(notes.canEdit)
        await notes.flush(); await notes.resolve(day, keepMine: true)
        XCTAssertTrue(server.recordedWrites.isEmpty)
        XCTAssertEqual(notes.text(day), "Private account A text")
        try store.api!.accept(session(account)); notes.stop(); await notes.flush()
        XCTAssertTrue(server.recordedWrites.isEmpty)
        let restored: [String: NoteDraft]? = try DraftStorage.load(account: account, key: "personal-notes")
        XCTAssertEqual(restored?[day]?.content, "Private account A text")
    }
    func testLateAcknowledgementDoesNotDiscardOldAccountDraft() async throws {
        let server = NotesTestServer(); let (store, notes, account, transport) = try fixture(server)
        defer { cleanup(notes, account, transport) }
        await notes.start(store: store); notes.edit(day, "Retain until account A confirms")
        let sent = expectation(description: "old account request sent")
        server.holdNextWrite { sent.fulfill() }
        let saving = Task { await notes.save(day) }
        await fulfillment(of: [sent], timeout: 3)
        notes.stop(); try store.api!.accept(session("account-B")); server.releaseWrite(); await saving.value
        XCTAssertNotNil(notes.drafts[day]?.pending)
        XCTAssertNil(notes.notes[day])
        XCTAssertEqual(server.recordedTokens, ["Bearer test-access-" + account])
        let restored: [String: NoteDraft]? = try DraftStorage.load(account: account, key: "personal-notes")
        XCTAssertNotNil(restored?[day]?.pending)
    }
    func testLostResponseRetriesSameMutationAndClearsAcknowledgedDraft() async throws {
        let server = NotesTestServer(); let (store, notes, account, transport) = try fixture(server)
        defer { cleanup(notes, account, transport) }
        await notes.start(store: store); notes.edit(day, "A committed note")
        server.loseNextResponse(); await notes.save(day)
        XCTAssertNotNil(notes.drafts[day]?.pending); XCTAssertNotNil(notes.errors[day])
        await notes.save(day)
        let writes = server.recordedWrites
        XCTAssertEqual(writes.count, 2)
        XCTAssertEqual(writes.first?["p_mutation_id"] as? String, writes.last?["p_mutation_id"] as? String)
        XCTAssertEqual(writes.last?["p_expected_revision"] as? Int, 0)
        XCTAssertEqual(notes.notes[day]?.revision, 1); XCTAssertNil(notes.drafts[day]); XCTAssertNil(notes.errors[day])
    }
    func testConflictRequiresSeeingNewRemoteVersionBeforeWriting() async throws {
        let server = NotesTestServer(); let (store, notes, account, transport) = try fixture(server)
        defer { cleanup(notes, account, transport) }
        await notes.start(store: store); notes.edit(day, "My note")
        server.setRemote(["note_date": day, "content": "Other device", "revision": 4, "mutation_id": "remote-4"])
        server.conflictNextWrite(); await notes.save(day)
        XCTAssertEqual(notes.conflicts[day]?.revision, 4)
        server.setRemote(["note_date": day, "content": "Changed again", "revision": 5, "mutation_id": "remote-5"])
        await notes.resolve(day, keepMine: true)
        XCTAssertEqual(notes.conflicts[day]?.revision, 5); XCTAssertEqual(server.recordedWrites.count, 1)
        await notes.resolve(day, keepMine: true)
        XCTAssertNil(notes.conflicts[day]); XCTAssertEqual(notes.notes[day]?.content, "My note")
        XCTAssertEqual(server.recordedWrites.last?["p_expected_revision"] as? Int, 5)
    }
}
#endif
