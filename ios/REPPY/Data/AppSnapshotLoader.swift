import Foundation

/// Fetches a complete account snapshot. The caller decides whether it is still current.
@MainActor struct AppSnapshotLoader {
    let api: SupabaseAPI

    func optionalProfile() async throws -> Profile? {
        guard let id = api.session?.user.id else { throw APIError.signedOut }
        let rows: [Profile] = try await api.rows("profiles", query: ["id": "eq.\(id)"])
        return rows.first
    }
    func profile() async throws -> Profile {
        guard let profile = try await optionalProfile() else { throw APIError.message("Профиль аккаунта не найден.") }
        return profile
    }

    private struct Version: Decodable, Equatable {
        let id: String
        let revision: Int
    }

    // Each PostgREST request has its own transaction. Only pair results with a
    // session revision that stayed unchanged throughout the paginated read.
    private func workouts(id: String? = nil, started: WorkoutSession? = nil) async throws -> ([WorkoutSession], [SetResult]) {
        let sessionsQuery = id.map { ["id": "eq.\($0)"] } ?? [:]
        let resultsQuery = id.map { ["session_id": "eq.\($0)"] } ?? [:]
        for attempt in 0..<3 {
            try Task.checkCancellation()
            let sessions: [WorkoutSession]
            if attempt == 0, let started { sessions = [started] }
            else { sessions = try await api.rows("workout_sessions", query: sessionsQuery) }
            let results: [SetResult] = try await api.rows("set_results", query: resultsQuery)
            var versionQuery = sessionsQuery
            versionQuery["select"] = "id,revision"
            let versions: [Version] = try await api.rows("workout_sessions", query: versionQuery)
            guard sessions.map({ Version(id: $0.id, revision: $0.revision) }) == versions else { continue }
            return (sessions, results)
        }
        throw APIError.message("Тренировка обновляется. Повтори загрузку через несколько секунд.")
    }

    func workout(id: String, started: WorkoutSession? = nil, allowMissingSets: Bool = false) async throws -> (WorkoutSession, [SetResult]) {
        let (sessions, results) = try await workouts(id: id, started: started)
        guard let session = sessions.first, session.id == id else { throw APIError.message("Тренировка больше недоступна.") }
        if !allowMissingSets, session.completed_at == nil,
           !WorkoutExecution.validate(sessionID: id, workout: session.workout_snapshot, results: results) {
            throw APIError.message("Не удалось загрузить все подходы. Открой тренировку ещё раз.")
        }
        return (session, results)
    }

    func data(for role: Role) async throws -> AppData {
        async let students: [Student] = api.rows("students")
        async let profiles: [Profile] = api.rows("profiles")
        async let relationships: [Relationship] = api.rows("trainer_student_relationships")
        async let assignments: [Assignment] = api.rows("assignments")
        async let execution = workouts()
        async let definitions: [ExerciseDefinition] = api.rows("exercise_definitions", query: ["archived_at": "is.null"])
        let subscriptions: [SubscriptionEntry]
        if role == .trainer { subscriptions = try await api.rows("rpc/get_trainer_subscription_entries") }
        else { subscriptions = try await api.rows("subscription_entries") }
        var snapshot = AppData()
        snapshot.students = try await students
        snapshot.profiles = try await profiles
        snapshot.relationships = try await relationships
        snapshot.assignments = try await assignments
        (snapshot.sessions, snapshot.results) = try await execution
        snapshot.definitions = try await definitions
        snapshot.subscriptions = subscriptions
        if role == .student {
            snapshot.assignments.removeAll { $0.status == "assigned" && $0.workout_snapshot.exercises.isEmpty }
            snapshot.sessions.removeAll { $0.completed_at == nil && $0.workout_snapshot.exercises.isEmpty }
        }
        try Task.checkCancellation()
        return snapshot
    }
}
