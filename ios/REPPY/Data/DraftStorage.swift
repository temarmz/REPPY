import Foundation

// Drafts are scoped to the authenticated account. Demo never shares its directory.
enum DraftStorage {
    private static func store() throws -> FileDraftStore {
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return FileDraftStore(root: directory.appendingPathComponent("REPPY/Drafts-v1", isDirectory: true))
    }
    static func save<T: Codable>(_ value: T, account: String, key: String) throws {
        try store().save(value, account: account, key: key)
    }
    static func load<T: Decodable>(account: String, key: String) throws -> T? {
        try store().load(account: account, key: key)
    }
    static func remove(account: String, key: String) throws {
        try store().remove(account: account, key: key)
    }
}

// Keep the last acknowledged base separate from the editable SessionDraft.
// Only resumable sessions are needed to open the editor without a network.
struct OfflineWorkouts: Codable {
    let profile: Profile
    let data: AppData

    init(profile: Profile, source: AppData) {
        self.profile = profile
        var active = AppData()
        let started = source.sessions.filter { $0.completed_at == nil && !$0.workout_snapshot.exercises.isEmpty }
        guard !started.isEmpty else { data = active; return }
        let sessionIDs = Set(started.map(\.id))
        let results = Dictionary(grouping: source.results.filter { sessionIDs.contains($0.session_id) }, by: \.session_id)
        let assignments = Set(source.assignments.filter { $0.status == "assigned" }.map(\.id))
        active.sessions = started.filter {
            assignments.contains($0.assignment_id) &&
            WorkoutExecution.validate(sessionID: $0.id, workout: $0.workout_snapshot, results: results[$0.id] ?? [])
        }.sorted { $0.started_at > $1.started_at }
        let ids = Set(active.sessions.map(\.assignment_id))
        active.assignments = source.assignments.filter { ids.contains($0.id) }
        active.results = active.sessions.flatMap { results[$0.id] ?? [] }
        self.data = active
    }

    static func canRecover(from error: Error) -> Bool {
        guard let error = error as? URLError else { return false }
        switch error.code {
        case .notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed: return true
        default: return false
        }
    }
}
