#if canImport(UIKit)
import XCTest
@testable import REPPY

private func nativeSnapshotFixture() throws -> AppData { try TestFixtures.load() }

private final class MemorySessionVault: SessionVault {
    var session: AuthSession?
    var invitationDraft: InvitationDraft?
    func readInvitation() throws -> InvitationDraft? { invitationDraft }
    func saveInvitation(_ draft: InvitationDraft?) throws { invitationDraft = draft }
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
            "/rest/v1/subscription_entries": json(data.subscriptions),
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
    func testEmailDeliveryAndResendUseSeparateDeadlines() {
        var delivery = EmailCodeDelivery()
        let address = "test@example.com"
        let now = Date()
        delivery.limit(address, seconds: 20, now: now)
        XCTAssertFalse(delivery.canResume(address, intent: .login, now: now))
        delivery.sent(to: address, intent: .login, now: now)
        XCTAssertEqual(delivery.remaining(address, now: now.addingTimeInterval(1)), 59)
        XCTAssertEqual(delivery.remaining("other@example.com", now: now), 0)
        XCTAssertFalse(delivery.canResume("other@example.com", intent: .login, now: now))
        XCTAssertFalse(delivery.canResume(address, intent: .trainer(name: "Анна"), now: now))
        XCTAssertTrue(delivery.canResume(address, intent: .login, now: now.addingTimeInterval(59)))
        delivery.limit(address, seconds: 5, verifying: true, now: now.addingTimeInterval(10))
        XCTAssertEqual(delivery.verificationDelay(address, now: now.addingTimeInterval(11)), 4)
        XCTAssertEqual(delivery.verificationDelay(address, now: now.addingTimeInterval(15)), 0)
        XCTAssertEqual(delivery.remaining(address, now: now.addingTimeInterval(15)), 45)
        XCTAssertEqual(delivery.remaining(address, now: now.addingTimeInterval(60)), 0)
        XCTAssertTrue(delivery.canResume(address, intent: .login, now: now.addingTimeInterval(599)))
        XCTAssertFalse(delivery.canResume(address, intent: .login, now: now.addingTimeInterval(600)))
    }

    func testCatalogRefreshPreservesSnapshotsRepeatsAndProgressForBothRoles() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        defer { cleanup(notes, account, transport) }
        let loader = AppSnapshotLoader(api: try XCTUnwrap(store.api))
        var sample = try nativeSnapshotFixture()
        let old = try XCTUnwrap(sample.sessions.first { $0.completed_at != nil && $0.workout_snapshot.exercises.count > 1 })
        let assignment = try XCTUnwrap(sample.assignments.first { $0.id == old.assignment_id })
        let squat = old.workout_snapshot.exercises[0], archived = old.workout_snapshot.exercises[1]
        let actual = try XCTUnwrap(sample.sessionResults(old.id).first { $0.exercise_instance_id == squat.id && $0.set_number == 1 })
        let index = try XCTUnwrap(sample.definitions.firstIndex { $0.id == squat.exerciseId })
        sample.definitions[index].name = "Приседания со штангой"
        let later = try XCTUnwrap(sample.sessions.firstIndex {
            $0.id != old.id && $0.completed_at != nil && $0.workout_snapshot.exercises.first?.exerciseId == squat.exerciseId
        })
        sample.sessions[later].workout_snapshot.exercises[0].name = sample.definitions[index].name
        sample.definitions.removeAll { $0.id == archived.exerciseId }
        let server = try SnapshotTestServer(data: sample) {}
        server.release()
        NativeHTTPStub.configure { stub in
            if let url = stub.request.url, url.lastPathComponent == "exercise_definitions" {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
                XCTAssertEqual(query?.first { $0.name == "archived_at" }?.value, "is.null")
            }
            server.handle(stub)
        }
        for role in [Role.trainer, .student] {
            let data = try await loader.data(for: role)
            XCTAssertEqual(data.selectableDefinitions.first { $0.id == squat.exerciseId }?.name, "Приседания со штангой")
            XCTAssertFalse(data.selectableDefinitions.contains { $0.id == archived.exerciseId })
            let plan = try XCTUnwrap(data.assignments.first { $0.id == assignment.id })
            let session = try XCTUnwrap(data.session(for: plan.id))
            XCTAssertEqual(plan.workout_snapshot, assignment.workout_snapshot)
            XCTAssertEqual(session.workout_snapshot, old.workout_snapshot)
            let repeatPlan = WorkoutExecution.planFromActual(sessionID: session.id, workout: session.workout_snapshot,
                                                             results: data.sessionResults(session.id)).repeated()
            XCTAssertEqual(repeatPlan.exercises.map(\.exerciseId), old.workout_snapshot.exercises.map(\.exerciseId))
            XCTAssertEqual(repeatPlan.exercises.map(\.name), old.workout_snapshot.exercises.map(\.name))
            XCTAssertEqual(repeatPlan.exercises[0].plannedSets.first, SetPlan(targetReps: actual.actual_reps, targetWeight: actual.actual_weight))
            XCTAssertFalse(repeatPlan.exercises[1].plannedSets.isEmpty)
            let groups = ExerciseProgress.collect(data: data, relationshipID: plan.relationship_id)
            let points = try XCTUnwrap(groups.first { $0.id == squat.progressKey }?.points)
            XCTAssertEqual(Set(points.map { $0.exercise.name }), [squat.name, "Приседания со штангой"])
            XCTAssertTrue(groups.contains { $0.id == archived.progressKey })
        }
    }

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

    private func emailStore(vault: MemorySessionVault) -> AppStore {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [NativeHTTPStub.self]
        let transport = URLSession(configuration: config)
        addTeardownBlock { transport.invalidateAndCancel(); NativeHTTPStub.configure(nil) }
        return AppStore(configuration: AppConfiguration(url: URL(string: "https://native-tests.supabase.co")!, key: "sb_publishable_test"),
                        transport: transport, vault: vault, observeChanges: false)
    }

    func testOnlyConfirmedVerificationFailuresRejectCode() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        let email = "test@example.com"
        let unknown = "Не удалось проверить код. Попробуй ещё раз."
        let invalid = "Код неверный или устарел. Попробуй ещё раз."
        for (status, payload, expected) in [
            (403, ["code": "otp_expired"], invalid),
            (400, ["error_code": "otp_expired"], invalid),
            (400, ["error": "validation_failed"], unknown),
            (403, ["message": "forbidden"], unknown),
            (200, ["message": "malformed"], unknown),
            (502, ["code": "otp_expired"], "Сервер REPPY временно недоступен. Попробуй ещё раз позже.")
        ] {
            NativeHTTPStub.configure { $0.respond(payload, status: status) }
            do { try await api.verifyEmail(email, code: "123456", intent: .login); XCTFail("Expected failure") }
            catch { XCTAssertEqual(EmailAuthError.message(for: error, verifying: true, intent: .login), expected) }
            XCTAssertNil(vault.session)
        }
        try api.accept(session("legacy"))
        NativeHTTPStub.configure { $0.respond(["error": "invalid_code"], status: 400) }
        do { _ = try await api.linkEmail(email, code: "123456"); XCTFail("Expected invalid code") }
        catch EmailAuthError.invalidCode { }
        NativeHTTPStub.configure { $0.respond(["error": "unavailable"], status: 503) }
        do { _ = try await api.linkEmail(email, code: "123456"); XCTFail("Expected service error") }
        catch EmailAuthError.service { }
        XCTAssertEqual(vault.session?.user.id, "legacy")
    }

    func testInvitationFailuresAllowRetryWithoutReplacingValidLink() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        let token = String(repeating: "a", count: 64)
        await store.bootstrap()
        try api.accept(session("student"))
        store.profile = Profile(id: "student", role: .student, display_name: "Анна Петрова")
        store.openInvitation(token)
        for failure in [URLError(.cannotFindHost), URLError(.dnsLookupFailed), URLError(.networkConnectionLost)] {
            NativeHTTPStub.configure { $0.fail(failure) }
            await store.acceptPendingInvitation()
            XCTAssertEqual(store.error, APIError.connectionMessage(for: failure))
            XCTAssertEqual(store.invitationToken, token)
            XCTAssertEqual(vault.session?.pendingInvitation, token)
        }
        let expired = "Invitation is not available: expired"
        NativeHTTPStub.configure { $0.respond(["message": expired], status: 503) }
        do {
            let _: [String: String] = try await api.rpc("get_student_invitation_preview", ["p_token": token], authenticated: false)
            XCTFail("Expected service error")
        } catch {
            XCTAssertEqual(InvitationFailure.classify(error).message, "Сервер REPPY временно недоступен. Попробуй ещё раз позже.")
        }
        await store.acceptPendingInvitation()
        XCTAssertEqual(store.error, EmailAuthError.service.localizedDescription)
        XCTAssertEqual(store.invitationToken, token)
        NativeHTTPStub.configure { $0.respond(["message": expired], status: 400) }
        await store.acceptPendingInvitation()
        XCTAssertTrue(store.error?.contains("новую ссылку") == true)
        XCTAssertNil(store.invitationToken)
        XCTAssertNil(vault.session?.pendingInvitation)
        for reason in ["used", "expired", "invalid", "revoked"] {
            XCTAssertFalse(InvitationFailure.classify(APIError.message("Invitation is not available: " + reason)).canRetry)
        }
        XCTAssertTrue(InvitationFailure.classify(URLError(.cannotFindHost)).canRetry)
        XCTAssertTrue(InvitationFailure.classify(EmailAuthError.service).canRetry)
        XCTAssertEqual(InvitationFailure.classify(APIError.invalidResponse).message, "Не удалось проверить приглашение. Попробуй ещё раз.")
        XCTAssertEqual(InvitationFailure.classify(APIError.message("Invitation is not available: used")).message,
                       "Это приглашение уже использовано. Войди в свой аккаунт.")
    }

    func testEmailSignInDoesNotEnrollOrTrustUnconfirmedAddress() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        let email = "coach@example.com"
        NativeHTTPStub.configure { stub in
            switch stub.request.url?.path {
            case "/auth/v1/otp":
                let body = stub.body
                XCTAssertEqual(body["create_user"] as? Bool, false)
                XCTAssertEqual(body["email"] as? String, email)
                stub.respond([:])
            case "/auth/v1/verify":
                let body = stub.body
                XCTAssertEqual(body["type"] as? String, "email")
                let verified = body["token"] as? String == "123456"
                stub.respond(["access_token": "ok", "refresh_token": "r", "user": [
                    "id": "test", "email": email, "email_confirmed_at": verified ? "today" : ""]])
            case "/rest/v1/profiles": stub.respond([])
            default: XCTFail("Login must not create a profile"); stub.fail(URLError(.unsupportedURL))
            }
        }
        try await api.sendEmail(email, intent: .login)
        try await api.sendEmail(email, intent: .student(token: String(repeating: "a", count: 64), name: nil))
        do { try await api.verifyEmail(email, code: "111111", intent: .login); XCTFail("Unconfirmed email") }
        catch EmailAuthError.identity { }
        XCTAssertNil(vault.session)
        try await api.verifyEmail(email, code: "123456", intent: .login)
        try await store.resumeVerifiedSession()
        XCTAssertTrue(store.needsProfile)
        XCTAssertNil(store.profile)
        XCTAssertNil(vault.session?.pendingTrainerName)
    }

    func testEmailTrainerRegistrationRecoversLostResponseByReadingProfile() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        let email = "coach@example.com", name = "Тренер Иван"
        let intent = EmailIntent.trainer(name: name)
        NativeHTTPStub.configure { stub in
            switch stub.request.url?.path {
            case "/auth/v1/otp":
                XCTAssertEqual(stub.body["create_user"] as? Bool, true)
                stub.respond([:])
            case "/auth/v1/verify":
                stub.respond(["access_token": "ok", "refresh_token": "r", "user": [
                    "id": "coach", "email": email, "email_confirmed_at": "today"]])
            case "/rest/v1/profiles": stub.respond([])
            case "/rest/v1/rpc/register_email_trainer":
                XCTAssertEqual(stub.body["p_display_name"] as? String, name)
                stub.fail(URLError(.networkConnectionLost))
            default: XCTFail("Unexpected request"); stub.fail(URLError(.unsupportedURL))
            }
        }
        try await api.sendEmail(email, intent: intent)
        try await api.verifyEmail(email, code: "123456", intent: intent)
        do { try await store.resumeVerifiedSession(); XCTFail("Expected lost response") } catch is URLError { }
        XCTAssertEqual(vault.session?.pendingTrainerName, name)
        NativeHTTPStub.configure { stub in
            XCTAssertEqual(stub.request.httpMethod, "GET")
            if stub.request.url?.path == "/rest/v1/profiles" {
                stub.respond([["id": "coach", "role": "trainer", "display_name": name]])
            } else { stub.respond([]) }
        }
        let reopened = emailStore(vault: vault)
        await reopened.bootstrap()
        XCTAssertEqual(reopened.profile?.role, .trainer)
        XCTAssertNil(vault.session?.pendingTrainerName)
    }

    func testVerificationNetworkFailureChecksSavedSessionExactlyOnce() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        let email = "student@example.com"
        var candidate = session("student")
        candidate.user.email = email
        candidate.user.email_confirmed_at = "today"
        vault.session = candidate
        let verify = expectation(description: "one OTP attempt")
        let user = expectation(description: "one read-only check")
        NativeHTTPStub.configure { stub in
            switch stub.request.url?.path {
            case "/auth/v1/verify":
                verify.fulfill()
                stub.respond([:], status: 408)
            case "/auth/v1/user":
                user.fulfill()
                XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Authorization"), "Bearer test-access-student")
                stub.respond(["id": "student", "email": email, "email_confirmed_at": "today"])
            default: XCTFail("Unexpected request"); stub.fail(URLError(.unsupportedURL))
            }
        }
        try await api.verifyEmail(email, code: "123456", intent: .login)
        await fulfillment(of: [verify, user], timeout: 2)
        XCTAssertEqual(api.session?.user.confirmedEmail, email)
    }

    func testLostVerificationCannotAdoptAnotherIdentity() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        let email = "student@example.com"
        var candidate = session("student")
        candidate.user.email_confirmed_at = "today"
        for address in ["other@example.com", email] {
            candidate.user.email = address
            vault.session = candidate
            NativeHTTPStub.configure { stub in
                if stub.request.url?.path == "/auth/v1/verify" { stub.fail(URLError(.networkConnectionLost)) }
                else {
                    XCTAssertEqual(address, email)
                    stub.respond(["id": "another", "email": email, "email_confirmed_at": "today"])
                }
            }
            do { try await api.verifyEmail(email, code: "123456", intent: .login); XCTFail("Unexpected login") }
            catch { XCTAssertNotNil(APIError.connectionMessage(for: error)) }
            XCTAssertNil(api.session)
        }
    }

    func testInvitationSurvivesLostOTPAndPlainLoginForSameAddressOnly() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        let email = "student@example.com", token = String(repeating: "b", count: 64)
        let intent = EmailIntent.student(token: token, name: "Анна Петрова")
        let expiry = Date().addingTimeInterval(3600)
        NativeHTTPStub.configure { stub in
            if stub.request.url?.path == "/auth/v1/otp" { stub.respond([:]) }
            else { stub.fail(URLError(.timedOut)) }
        }
        try await api.sendEmail(email, intent: intent, invitationExpiry: expiry)
        do { try await api.verifyEmail(email, code: "123456", intent: intent); XCTFail("Lost response") }
        catch {
            XCTAssertEqual(EmailAuthError.message(for: error, verifying: true, intent: intent),
                           "Связь прервалась. Проверь подключение и попробуй ещё раз. Если код уже использован, запроси новый.")
        }
        XCTAssertNil(vault.session)
        XCTAssertEqual(vault.invitationDraft?.expiresAt, expiry)
        NativeHTTPStub.configure { stub in
            switch stub.request.url?.path {
            case "/auth/v1/verify":
                let address = stub.body["email"] as! String
                stub.respond(["access_token": "ok", "refresh_token": "r", "user": [
                    "id": address == email ? "student" : "other", "email": address, "email_confirmed_at": "today"]])
            case "/rest/v1/profiles": stub.respond([])
            default: XCTFail("No automatic acceptance"); stub.fail(URLError(.unsupportedURL))
            }
        }
        for address in ["other@example.com", email] {
            vault.session = nil
            let reopened = emailStore(vault: vault)
            await reopened.bootstrap()
            XCTAssertNil(reopened.invitationToken)
            try await reopened.api?.verifyEmail(address, code: "654321", intent: .login)
            try await reopened.resumeVerifiedSession()
            XCTAssertTrue(reopened.needsProfile)
            XCTAssertEqual(reopened.invitationToken, address == email ? token : nil)
            XCTAssertEqual(vault.session?.pendingStudentName, address == email ? "Анна Петрова" : nil)
            if address == email {
                XCTAssertEqual(vault.invitationDraft?.userID, "student")
                reopened.closeInvitation()
                XCTAssertNil(vault.invitationDraft)
                XCTAssertNil(vault.session?.pendingInvitation)
            }
        }
    }

    func testExpiredInvitationAndReusedEmailNeverResume() throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        var account = session("student")
        account.user.email = "student@example.com"
        account.user.email_confirmed_at = "today"
        try api.accept(account)
        for expiry in [Date.distantFuture, Date.distantPast] {
            vault.invitationDraft = InvitationDraft(backend: api.configuration.url, email: "student@example.com",
                token: String(repeating: "x", count: 64), name: "Анна", expiresAt: expiry, userID: "different")
            XCTAssertNil(try api.resumeInvitation())
            XCTAssertNil(api.session?.pendingInvitation)
        }
        XCTAssertNil(vault.invitationDraft)
    }

    func testEmailInvitationWaitsForExplicitAcceptanceAfterRestart() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        let email = "student@example.com", token = String(repeating: "b", count: 64), name = "Анна Петрова"
        let intent = EmailIntent.student(token: token, name: name)
        NativeHTTPStub.configure { stub in
            switch stub.request.url?.path {
            case "/auth/v1/otp":
                XCTAssertEqual(stub.body["create_user"] as? Bool, true)
                stub.respond([:])
            case "/auth/v1/verify":
                stub.respond(["access_token": "ok", "refresh_token": "r", "user": [
                    "id": "student", "email": email, "email_confirmed_at": "today"]])
            case "/rest/v1/profiles": stub.respond([])
            default: XCTFail("Unexpected request before acceptance"); stub.fail(URLError(.unsupportedURL))
            }
        }
        try await api.sendEmail(email, intent: intent)
        try await api.verifyEmail(email, code: "123456", intent: intent)
        let reopened = emailStore(vault: vault)
        await reopened.bootstrap()
        XCTAssertTrue(reopened.needsProfile)
        XCTAssertEqual(reopened.invitationToken, token)
        XCTAssertEqual(vault.session?.pendingStudentName, name)
        NativeHTTPStub.configure { stub in
            switch stub.request.url?.path {
            case "/rest/v1/rpc/accept_student_invitation":
                let body = stub.body
                XCTAssertEqual(body["p_token"] as? String, token)
                XCTAssertEqual(body["p_display_name"] as? String, name)
                stub.respond([:])
            case "/rest/v1/profiles": stub.respond([["id": "student", "role": "student", "display_name": name]])
            default: XCTAssertEqual(stub.request.httpMethod, "GET"); stub.respond([])
            }
        }
        await reopened.acceptPendingInvitation()
        XCTAssertEqual(reopened.profile?.role, .student)
        XCTAssertNil(vault.invitationDraft)
        XCTAssertNil(vault.session?.pendingStudentName)
        XCTAssertNil(vault.session?.pendingInvitation)
    }

    func testEmailExistingStudentKeepsNameAndTrainerCannotAccept() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        var account = session("member")
        account.user.email = "student@example.com"
        account.user.email_confirmed_at = "today"
        try api.accept(account)
        store.profile = Profile(id: "member", role: .trainer, display_name: "Анна Петрова")
        let token = String(repeating: "a", count: 64)
        store.openInvitation(token)
        NativeHTTPStub.configure { stub in
            XCTFail("Trainers cannot accept")
            stub.fail(URLError(.unsupportedURL))
        }
        await store.acceptPendingInvitation()
        XCTAssertNotNil(store.error)
        XCTAssertEqual(store.invitationToken, token)
        store.profile?.role = .student
        NativeHTTPStub.configure { stub in
            if stub.request.url?.path == "/rest/v1/rpc/accept_student_invitation" {
                let body = stub.body
                XCTAssertEqual(body["p_token"] as? String, token)
                XCTAssertNil(body["p_display_name"])
                stub.respond([:])
            } else { XCTAssertEqual(stub.request.httpMethod, "GET"); stub.respond([]) }
        }
        await store.acceptPendingInvitation(displayName: "Другое имя")
        XCTAssertNil(store.error)
        XCTAssertEqual(store.profile?.display_name, "Анна Петрова")
        XCTAssertNil(vault.session?.pendingInvitation)
    }

    func testEmailPromptRequiresMatchingOnlineAccountWithoutInvitation() throws {
        let store = emailStore(vault: MemorySessionVault())
        let api = try XCTUnwrap(store.api)
        try api.accept(session("legacy"))
        XCTAssertNil(store.emailPromptAccount)
        store.profile = Profile(id: "legacy", role: .trainer, display_name: "Тренер")
        XCTAssertEqual(store.emailPromptAccount, "legacy")
        store.networkAvailable = false
        XCTAssertNil(store.emailPromptAccount)
        store.networkAvailable = true
        store.isDemo = true
        XCTAssertNil(store.emailPromptAccount)
        store.isDemo = false
        store.invitation = "waiting"
        XCTAssertNil(store.emailPromptAccount)
        store.invitation = ""
        store.profile = Profile(id: "student", role: .student, display_name: "Ученик")
        XCTAssertNil(store.emailPromptAccount)
        var current = session("student")
        current.user.email = "test@users.reppy.invalid"
        try api.accept(current)
        XCTAssertEqual(store.emailPromptAccount, "student")
        current.user.email = "test@example.com"
        try api.accept(current)
        XCTAssertNil(store.emailPromptAccount)
        current.user.email_confirmed_at = "today"
        try api.accept(current)
        XCTAssertNil(store.emailPromptAccount)
    }

    func testEmailLinkRateLimitAndConflictKeepSession() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        try api.accept(session("legacy"))
        NativeHTTPStub.configure { $0.respond(["error": "rate_limited", "retryAfterSeconds": 90], status: 429) }
        do { _ = try await api.linkEmail("test@example.com"); XCTFail("Expected cooldown") }
        catch EmailAuthError.rateLimited(let seconds) { XCTAssertEqual(seconds, 90) }
        NativeHTTPStub.configure { $0.respond(["error": "email_unavailable"], status: 409) }
        do { _ = try await api.linkEmail("test@example.com"); XCTFail("Expected conflict") }
        catch EmailAuthError.unavailable { }
        XCTAssertEqual(vault.session?.user.id, "legacy")
        XCTAssertNil(vault.session?.user.confirmedEmail)
    }

    func testEmailLinkUsesOldSessionAndCannotReplaceAccount() async throws {
        let vault = MemorySessionVault()
        let store = emailStore(vault: vault)
        let api = try XCTUnwrap(store.api)
        let email = "student@example.com"
        try api.accept(session("student"))
        NativeHTTPStub.configure { stub in
            XCTAssertEqual(stub.request.url?.path, "/functions/v1/link-email")
            XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Authorization"), "Bearer test-access-student")
            XCTAssertEqual(stub.body["email"] as? String, email)
            stub.respond(["status": "sent"])
        }
        let linked = try await api.linkEmail(email)
        XCTAssertFalse(linked)
        for id in ["other", "student"] {
            NativeHTTPStub.configure { stub in
                switch stub.request.url?.path {
                case "/functions/v1/link-email":
                    XCTAssertEqual(stub.body["code"] as? String, "123456")
                    stub.respond(["status": "linked"])
                case "/auth/v1/token":
                    stub.respond(["access_token": "new", "refresh_token": "r", "user": [
                        "id": id, "email": email, "email_confirmed_at": "today"]])
                default: XCTFail("Unexpected request"); stub.fail(URLError(.unsupportedURL))
                }
            }
            if id == "other" {
                do { _ = try await api.linkEmail(email, code: "123456"); XCTFail("Changed account") }
                catch APIError.invalidResponse { }
                XCTAssertNil(vault.session?.user.confirmedEmail)
                XCTAssertEqual(vault.session?.user.id, "student")
            } else {
                let success = try await api.linkEmail(email, code: "123456")
                XCTAssertTrue(success)
                XCTAssertEqual(vault.session?.user.confirmedEmail, email)
                XCTAssertEqual(vault.session?.user.id, "student")
            }
        }
    }

    func testPhoneLoginAndInvitationRequireSeparateConfirmation() async throws {
        let configuration = URLSessionConfiguration.ephemeral; configuration.protocolClasses = [NativeHTTPStub.self]
        let transport = URLSession(configuration: configuration); defer { transport.invalidateAndCancel(); NativeHTTPStub.configure(nil) }
        let vault = MemorySessionVault()
        let store = AppStore(configuration: AppConfiguration(url: URL(string: "https://native-tests.supabase.co")!, key: "sb_publishable_test"), transport: transport, vault: vault, observeChanges: false)
        let api = try XCTUnwrap(store.api)
        let phone = "+79123456789", token = String(repeating: "a", count: 64)
        NativeHTTPStub.configure { stub in
            switch stub.request.url?.path {
            case "/auth/v1/otp":
                XCTAssertEqual(stub.body["create_user"] as? Bool, false)
                XCTAssertEqual(stub.body["phone"] as? String, phone)
                stub.respond([:])
            case "/auth/v1/verify":
                XCTAssertEqual(stub.body["type"] as? String, "sms")
                stub.respond(["access_token": "ok", "refresh_token": "r", "user": ["id": "student", "phone": "79123456789", "phone_confirmed_at": "today"]])
            case "/rest/v1/profiles": stub.respond([])
            default: XCTFail("Unexpected request before confirmation"); stub.fail(URLError(.unsupportedURL))
            }
        }
        try await api.sendSMS(phone: phone, linking: false, create: false)
        store.invitation = token
        try await api.verifySMS(phone: phone, code: "012345", linking: false, invitation: token)
        try await store.resumeVerifiedSession()
        XCTAssertEqual(vault.session?.pendingInvitation, token)
        XCTAssertTrue(store.needsProfile)
        let accepted = expectation(description: "explicit acceptance")
        NativeHTTPStub.configure { stub in
            XCTAssertEqual(stub.request.url?.path, "/rest/v1/rpc/accept_student_invitation")
            XCTAssertEqual(stub.body["p_token"] as? String, token)
            accepted.fulfill()
            stub.respond(["message": "expired"], status: 400)
        }
        await store.acceptPendingInvitation()
        await fulfillment(of: [accepted], timeout: 2)
        XCTAssertNotNil(store.error)
        XCTAssertEqual(store.invitation, token)
        XCTAssertEqual(vault.session?.pendingInvitation, token)
    }

    func testPhoneLinkCannotReplaceAccount() async throws {
        let configuration = URLSessionConfiguration.ephemeral; configuration.protocolClasses = [NativeHTTPStub.self]
        let transport = URLSession(configuration: configuration); defer { transport.invalidateAndCancel(); NativeHTTPStub.configure(nil) }
        let vault = MemorySessionVault()
        let api = SupabaseAPI(configuration: AppConfiguration(url: URL(string: "https://native-tests.supabase.co")!, key: "sb_publishable_test"), transport: transport, vault: vault)
        try api.accept(session("trainer"))
        let phone = "+79123456789"
        NativeHTTPStub.configure { stub in
            if stub.request.url?.path == "/auth/v1/user" {
                XCTAssertEqual(stub.request.httpMethod, "PUT")
                XCTAssertEqual(stub.request.value(forHTTPHeaderField: "Authorization"), "Bearer test-access-trainer")
                stub.respond([:]); return
            }
            XCTAssertEqual(stub.body["type"] as? String, "phone_change")
            if stub.body["token"] as? String == "000000" { stub.respond(["error": "invalid"], status: 403); return }
            let id = stub.body["token"] as? String == "123456" ? "other" : "trainer"
            stub.respond(["access_token": "next", "refresh_token": "r", "user": ["id": id, "phone": phone, "phone_confirmed_at": "today"]])
        }
        try await api.sendSMS(phone: phone, linking: true, create: false)
        for code in ["000000", "123456"] {
            do { try await api.verifySMS(phone: phone, code: code, linking: true, invitation: nil); XCTFail("Invalid verification accepted") } catch { }
            XCTAssertEqual(vault.session?.access_token, "test-access-trainer")
        }
        try await api.verifySMS(phone: phone, code: "654321", linking: true, invitation: nil)
        XCTAssertEqual(vault.session?.user.confirmedPhone, phone)
        XCTAssertEqual(vault.session?.user.id, "trainer")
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
        try? DraftStorage.remove(account: account, key: "active-workouts:native-tests.supabase.co")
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

        // Recreate the store and load the correction through the same HTTP
        // snapshot reader used by history and the progress timeline.
        let reopened = AppStore(configuration: store.api?.configuration, transport: transport, vault: MemorySessionVault(), observeChanges: false)
        reopened.profile = store.profile
        try reopened.api?.accept(session(account))
        let snapshot = try SnapshotTestServer(data: store.data) {}
        snapshot.release()
        NativeHTTPStub.configure(snapshot.handle)
        try await reopened.loadData()
        let assignment = try XCTUnwrap(source.assignments.first { $0.id == previous.assignment_id })
        let groups = reopened.progressGroups(relationshipIDs: [assignment.relationship_id])
        let point = try XCTUnwrap(groups.flatMap(\.points).first { $0.id == previous.id && $0.results.contains(corrected[0]) })
        XCTAssertEqual(point.session.completed_at, previous.completed_at)
        XCTAssertEqual(reopened.data.session(for: assignment.id)?.completed_at, previous.completed_at)
        XCTAssertEqual(reopened.data.sessionResults(previous.id).first { $0.id == corrected[0].id }, corrected[0])
        NativeHTTPStub.configure { stub in
            if stub.request.url?.path == "/rest/v1/rpc/save_session_progress" {
                stub.respond(["code": "PT409"], status: 409)
            } else { server.handle(stub) }
        }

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

    func testOfflineLaunchRestoresOnlyActiveWorkoutAndRetainsDraftUntilAcknowledged() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        let sample = try nativeSnapshotFixture()
        let assignment = try XCTUnwrap(sample.assignments.first { $0.status == "assigned" && !$0.workout_snapshot.exercises.isEmpty })
        let original = WorkoutSession(id: "offline-workout", assignment_id: assignment.id, workout_snapshot: assignment.workout_snapshot,
            recorded_by_role: .student, started_at: ReppyDate.timestamp(), completed_at: nil, mood: nil, comment: nil, charge_status: nil, revision: 3)
        let results = WorkoutExecution.initialResults(sessionID: original.id, workout: original.workout_snapshot)
        let key = "active:" + original.id
        defer { try? DraftStorage.remove(account: account, key: key); cleanup(notes, account, transport) }
        store.profile?.role = .student
        store.data = sample
        store.data.sessions.append(original)
        store.data.results += results
        NativeHTTPStub.configure { $0.fail(URLError(.notConnectedToInternet)) }
        // A satisfied network path does not guarantee a reachable server.
        let continued = try await store.startSession(assignment)
        XCTAssertEqual(continued, original.id)
        var workout = original.workout_snapshot
        workout.exercises[0].plannedSets.append(SetPlan(targetReps: 12, targetWeight: 5))
        var edited = WorkoutExecution.reconcile(sessionID: original.id, previous: original.workout_snapshot, proposed: workout, results: results)
        edited.results[0].actual_reps = 33
        try DraftStorage.save(SessionDraft(session: original, workout: workout, results: edited.results), account: account, key: key)

        func launch(as id: String) async -> AppStore {
            let vault = MemorySessionVault()
            vault.session = session(id)
            let next = AppStore(configuration: store.api?.configuration, transport: transport, vault: vault, observeChanges: false)
            await next.bootstrap()
            return next
        }
        let other = await launch(as: account + "-other")
        XCTAssertNil(other.profile)
        XCTAssertTrue(other.data.sessions.isEmpty)
        XCTAssertNil(other.restoreDraft(key: key) as SessionDraft?)
        NativeHTTPStub.configure { $0.respond(["message": "expired"], status: 401) }
        let expired = await launch(as: account)
        XCTAssertNil(expired.profile)
        XCTAssertNil(expired.resumedWorkoutID)
        NativeHTTPStub.configure { $0.fail(URLError(.notConnectedToInternet)) }
        let recovered = await launch(as: account)
        XCTAssertEqual(recovered.profile?.role, .student)
        XCTAssertTrue(recovered.offlineWorkoutsOnly)
        XCTAssertEqual(recovered.resumedWorkoutID, original.id)
        XCTAssertEqual(recovered.data.sessions.map(\.id), [original.id])
        XCTAssertEqual(recovered.data.assignments.map(\.id), [assignment.id])
        XCTAssertTrue(recovered.data.students.isEmpty)
        XCTAssertTrue(recovered.data.subscriptions.isEmpty)
        XCTAssertEqual(recovered.data.results, results)
        let pending: SessionDraft = try XCTUnwrap(recovered.restoreDraft(key: key))
        XCTAssertEqual(pending.results, edited.results)
        let failed = await recovered.run { try await recovered.saveProgress(original, workout: pending.workout, results: pending.results, baseResults: results) }
        XCTAssertFalse(failed)
        XCTAssertNotNil(recovered.error)
        XCTAssertEqual(recovered.data.results, results)
        XCTAssertNotNil(recovered.restoreDraft(key: key) as SessionDraft?)

        var saved = original
        saved.revision += 1
        var divergent = results
        divergent[0].actual_reps = 44
        let remote = try StartTestServer(session: saved, results: divergent, failRead: false)
        NativeHTTPStub.configure { stub in
            if stub.request.httpMethod == "POST" {
                XCTAssertEqual(stub.body["p_expected_revision"] as? Int, original.revision)
                stub.respond(["code": "PT409"], status: 409)
            } else { remote.handle(stub) }
        }
        let conflict = await recovered.run { try await recovered.saveProgress(original, workout: pending.workout, results: pending.results, baseResults: results) }
        XCTAssertFalse(conflict)
        XCTAssertTrue(recovered.conflict)
        XCTAssertEqual(recovered.data.results, results)
        XCTAssertNotNil(recovered.restoreDraft(key: key) as SessionDraft?)

        // A 2xx containing the old plan is not a successful write.
        let invalid = try jsonObject(saved)
        NativeHTTPStub.configure { $0.respond(invalid) }
        let rejected = await recovered.run { try await recovered.saveProgress(original, workout: pending.workout, results: pending.results, baseResults: results) }
        XCTAssertFalse(rejected)
        XCTAssertNotNil(recovered.error)
        XCTAssertEqual(recovered.data.results, results)
        saved.workout_snapshot = pending.workout
        let row = try jsonObject(saved)
        NativeHTTPStub.configure { stub in
            XCTAssertEqual(stub.request.url?.path, "/rest/v1/rpc/save_session_progress")
            let body = stub.body
            XCTAssertEqual(body["p_expected_revision"] as? Int, original.revision)
            XCTAssertEqual((body["p_results"] as? [[String: Any]])?.count, results.count + 1)
            stub.respond(row)
        }
        let success = await recovered.run { try await recovered.saveProgress(original, workout: pending.workout, results: pending.results, baseResults: results) }
        XCTAssertTrue(success)
        XCTAssertNil(recovered.error)
        XCTAssertEqual(recovered.data.sessions.count, 1)
        XCTAssertEqual(recovered.data.results.count, results.count + 1)
        XCTAssertTrue(pending.matches(try XCTUnwrap(recovered.data.sessions.first), results: recovered.data.results))
    }

    func testRescheduleRequiresOriginalRevisionAndRestoresLostResponse() async throws {
        let (store, notes, account, transport) = try fixture(NotesTestServer())
        defer { cleanup(notes, account, transport) }
        var assignment = try XCTUnwrap(nativeSnapshotFixture().assignments.first)
        assignment.status = "assigned"
        assignment.format = .inPerson
        assignment.scheduled_for = "2035-05-17"
        assignment.scheduled_time = "19:15:00"
        assignment.reschedule_requested_at = nil
        store.profile?.role = .student
        store.data.assignments = [assignment]
        let date = ReppyDate.fromDay("2035-05-18")
        let time = "11:00"
        NativeHTTPStub.configure { $0.fail(URLError(.notConnectedToInternet)) }
        let sent = await store.run { try await store.requestReschedule(assignment, date: date, time: time) }
        XCTAssertFalse(sent)
        XCTAssertNil(store.data.assignments.first?.reschedule_requested_at)
        var proposal = assignment
        proposal.revision += 1
        proposal.reschedule_scheduled_for = ReppyDate.day(date)
        proposal.reschedule_scheduled_time = time + ":00"
        proposal.reschedule_requested_at = ReppyDate.timestamp()
        let row = try jsonObject(proposal)
        var superseded = proposal
        superseded.revision += 2
        let staleRow = try jsonObject(superseded)
        NativeHTTPStub.configure { stub in
            if stub.request.httpMethod == "POST" { stub.respond(["code": "PT409"], status: 409) }
            else { stub.respond([staleRow]) }
        }
        do {
            try await store.requestReschedule(assignment, date: date, time: time)
            XCTFail("An identical proposal several revisions later must not acknowledge this submission")
        } catch { XCTAssertEqual(error as? APIError, .conflict) }
        NativeHTTPStub.configure { stub in
            if stub.request.httpMethod == "POST" {
                let body = stub.body
                XCTAssertEqual(body["p_expected_revision"] as? Int, assignment.revision)
                XCTAssertEqual(body["p_scheduled_for"] as? String, "2035-05-18")
                XCTAssertEqual(body["p_scheduled_time"] as? String, time)
                stub.respond(["code": "PT409"], status: 409)
            } else { stub.respond([row]) }
        }
        let restored = await store.run { try await store.requestReschedule(assignment, date: date, time: time) }
        XCTAssertTrue(restored)
        XCTAssertEqual(store.data.assignments.count, 1)
        XCTAssertEqual(store.data.assignments.first?.scheduled_for, assignment.scheduled_for)
        XCTAssertEqual(store.data.assignments.first?.scheduled_time, assignment.scheduled_time)
        XCTAssertEqual(store.data.assignments.first?.reschedule_scheduled_time, proposal.reschedule_scheduled_time)
        NativeHTTPStub.configure { stub in XCTFail("Stale form sent a network request"); stub.fail(URLError(.badURL)) }
        var changed = assignment
        changed.revision += 1
        for stale in [[proposal], [changed], []] {
            store.data.assignments = stale
            do { try await store.requestReschedule(assignment, date: date, time: time); XCTFail("Stale form must fail") }
            catch { XCTAssertEqual(error as? APIError, .conflict) }
        }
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
        defer { try? vault.save(nil); try? vault.saveInvitation(nil) }
        XCTAssertNil(try vault.read())
        let draft = InvitationDraft(backend: URL(string: "https://example.com")!, email: "student@example.com",
                                    token: String(repeating: "a", count: 64), name: "Анна", expiresAt: .distantFuture)
        try vault.saveInvitation(draft)
        XCTAssertNil(try vault.read())
        try vault.save(session("keychain-test"))
        XCTAssertEqual(try vault.read()?.user.id, "keychain-test")
        try vault.save(nil); XCTAssertNil(try vault.read())
        XCTAssertEqual(try vault.readInvitation()?.token, draft.token)
        try vault.saveInvitation(nil)
        XCTAssertNil(try vault.readInvitation())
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
