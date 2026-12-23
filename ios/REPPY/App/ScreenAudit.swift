#if DEBUG
import SwiftUI

extension AppStore {
    func prepareOfflineAudit(key: String) async throws {
        let arguments = ProcessInfo.processInfo.arguments
        guard isDemo, arguments.contains("--audit-namespace"), var profile else { throw APIError.invalidResponse }
        if arguments.contains("--audit-seed-workout") {
            guard let assignment = data.assignments.first(where: { $0.id == "assignment-artem-push-today" }) else { throw APIError.invalidResponse }
            _ = try await startSession(assignment)
            profile.id = accountKey
            try DraftStorage.save(OfflineWorkouts(profile: profile, source: data), account: accountKey, key: key)
        }
        networkAvailable = false
        if arguments.contains("--audit-reconnect") {
            Task {
                try? await Task.sleep(for: .seconds(6))
                networkAvailable = true
            }
        }
    }
}

// Deterministic, demo-only entry points for visual acceptance on Simulator.
// Release builds do not contain the audit host or its launch arguments.
struct ScreenAuditHost: View {
    static var route: String? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "--audit-screen"), arguments.indices.contains(index + 1) else { return nil }
        return arguments[index + 1]
    }
    @EnvironmentObject private var store: AppStore
    @StateObject private var notes = NotesStore()
    @State private var tab = AppTab.home
    @State private var pushed = false
    @State private var modal = false
    @State private var ready = false
    @State private var sessionID = ""
    @State private var workout = Workout()
    private var route: String { Self.route ?? "home" }
    private var relationship: Relationship? { store.data.relationships.first }
    private var assignment: Assignment? {
        let arguments = ProcessInfo.processInfo.arguments
        let requestedID = arguments.firstIndex(of: "--audit-assignment-id").flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
        return store.data.assignments.first { $0.id == (requestedID ?? "assignment-artem-push-today") }
    }
    private var modalRoutes: Set<String> { ["student-form", "instruction", "instruction-editor", "reorder", "structure", "exercise-picker"] }
    var body: some View {
        TabView(selection: $tab) {
            NavigationStack {
                DashboardScreen().navigationDestination(isPresented: $pushed) { destination }
            }.tabItem { Label("Главная", systemImage: "house") }.tag(AppTab.home)
            NavigationStack { CalendarScreen() }.tabItem { Label("Календарь", systemImage: "calendar") }.tag(AppTab.calendar)
            if store.isTrainer { NavigationStack { StudentsScreen() }.tabItem { Label("Ученики", systemImage: "person.2") }.tag(AppTab.clients) }
            NavigationStack { NotesScreen() }.tabItem { Label("Заметки", systemImage: "note.text") }.tag(AppTab.notes)
        }
        .tint(AppTab.tint)
        .environmentObject(notes)
        .sheet(isPresented: $modal) { NavigationStack { destination } }
        .task {
            guard !ready else { return }; ready = true
            if ProcessInfo.processInfo.arguments.contains("--audit-large-progress") { store.data = largeProgressHistory() }
            // Corrections can reorder sessions. Keep showing the originally opened result.
            if route == "result" || route == "feedback" {
                sessionID = store.data.sessions.first(where: { $0.completed_at != nil })?.id ?? ""
            }
            await notes.start(store: store)
            if ["active", "structure", "finish"].contains(route), var assignment {
                do {
                    if ProcessInfo.processInfo.arguments.contains("--audit-single-set"),
                       var exercise = assignment.workout_snapshot.exercises.first {
                        exercise.loadMode = .external
                        exercise.measureType = .reps
                        exercise.plannedSets = [SetPlan(targetReps: 8, targetWeight: 75.5)]
                        assignment.workout_snapshot.exercises = [exercise]
                    }
                    sessionID = try await store.startSession(assignment)
                    if let kind = ProcessInfo.processInfo.environment["REPPY_AUDIT_WEB_DRAFT"],
                       let index = store.data.sessions.firstIndex(where: { $0.id == sessionID }) {
                        let session = store.data.sessions[index]
                        var local = SessionDraft(session: session, workout: session.workout_snapshot,
                                                 results: store.data.sessionResults(sessionID))
                        if kind == "changed", !local.results.isEmpty { local.results[0].actual_reps += 1 }
                        try DraftStorage.save(local, account: store.accountKey, key: "active:" + sessionID)
                        store.data.sessions[index].revision += 1
                    }
                } catch { store.present(error) }
            }
            workout = assignment?.workout_snapshot ?? Workout()
            if route == "invited", let index = store.data.relationships.firstIndex(where: { $0.id == relationship?.id }) { store.data.relationships[index].status = "invited" }
            if route == "long-editor", let index = store.data.assignments.firstIndex(where: { $0.id == assignment?.id }) {
                store.data.assignments[index].workout_snapshot.name = "Силовая тренировка на всё тело с акцентом на технику"
                for exerciseIndex in store.data.assignments[index].workout_snapshot.exercises.indices {
                    store.data.assignments[index].workout_snapshot.exercises[exerciseIndex].name += " с длинным пояснением техники выполнения"
                }
            }
            if route == "empty-library" { store.data.definitions = [] }
            if ProcessInfo.processInfo.arguments.contains("--audit-catalog-collision") {
                let system = ExerciseDefinition(id: "system", name: "Пуловер", primary_muscle: "Спина", muscle_groups: ["Спина"],
                                                equipment: "Гантель", measure_type: .reps, load_mode: .external)
                var personal = system
                personal.id = "personal"; personal.owner_id = store.profile?.id; personal.equipment = "Блок"
                store.data.definitions = [system, personal]
            }
            if route == "empty-history" { store.data.assignments = [] }
            if route == "empty-progress" { store.data.sessions = []; store.data.results = [] }
            if route == "notes-conflict" {
                let day = notes.firstDay
                notes.drafts[day] = NoteDraft(content: "Мой текст: план на сегодня и наблюдения по технике.", revision: 1, mutationID: "audit")
                notes.conflicts[day] = PersonalNote(note_date: day, content: "Текст с другого устройства: обновлённый план.", revision: 2, mutation_id: "audit-server")
                notes.errors[day] = "Эта заметка изменилась на другом устройстве."
            }
            if route == "empty-home" { store.data.assignments = []; store.data.sessions = []; store.data.results = []; store.data.subscriptions = [] }
            if route == "error" { store.error = "Не удалось сохранить изменения. Проверь подключение и повтори попытку." }
            switch route {
            case "home", "empty-home", "error": break
            case "calendar": tab = .calendar
            case "students": tab = .clients
            case "notes", "notes-calendar", "notes-conflict": tab = .notes
            default: if modalRoutes.contains(route) { modal = true } else { pushed = true }
            }
        }
        .onDisappear { notes.stop() }
    }
    private func largeProgressHistory() -> AppData {
        var data = store.data
        guard var source = data.sessions.first(where: { session in
            session.completed_at != nil && data.assignments.contains { $0.id == session.assignment_id && (store.isTrainer || store.ownRelationshipIDs.contains($0.relationship_id)) }
        }), let exercise = source.workout_snapshot.exercises.first else { return data }
        let valid = data.sessionResults(source.id).filter { $0.exercise_instance_id == exercise.id && $0.valid(for: exercise) }
        guard !valid.isEmpty else { return data }
        source.workout_snapshot.exercises = (0..<30).map { index in
            var copy = exercise; copy.id = "stress-instance-\(index)"; copy.exerciseId = "stress-exercise-\(index)"
            copy.name = String(format: "Нагрузочное упражнение %02d", index + 1); return copy
        }
        data.sessions = []; data.results = []
        for index in 0..<156 {
            var session = source; session.id = "stress-session-\(index)"
            session.completed_at = ReppyDate.timestamp(Date().addingTimeInterval(-Double((156 - index) * 2 * 86400)))
            data.sessions.append(session)
            for item in session.workout_snapshot.exercises {
                for result in valid {
                    var copy = result; copy.session_id = session.id; copy.exercise_instance_id = item.id
                    copy.actual_weight += Double(index); data.results.append(copy)
                }
            }
        }
        return data
    }
    @ViewBuilder private var destination: some View {
        switch route {
        case "profile": ProfileScreen()
        case "student", "invited": if let student = store.data.students.first { StudentScreen(studentID: student.id) }
        case "student-form": if let student = store.data.students.first { StudentFormScreen(student: student) }
        case "invite", "invite-ready": InviteStudentScreen()
        case "repeat": if let relationship { StudentAssignmentPickerScreen(relationshipID: relationship.id) }
        case "editor", "long-editor": AssignmentEditorScreen(original: assignment)
        case "new-editor": AssignmentEditorScreen(relationshipID: relationship?.id)
        case "assignment", "reschedule": if let assignment { AssignmentScreen(assignmentID: assignment.id) }
        case "history", "empty-history": HistoryScreen(relationshipID: store.isTrainer ? relationship?.id : nil, back: true)
        case "result", "feedback": if !sessionID.isEmpty { SessionResultScreen(sessionID: sessionID) }
        case "progress", "empty-progress": ProgressScreen(relationshipID: relationship?.id)
        case "progress-detail": ProgressScreen(relationshipID: relationship?.id, exerciseKey: relationship.flatMap { store.progressGroups(relationshipIDs: [$0.id]).first?.id })
        case "ledger": if let relationship { SubscriptionHistoryScreen(relationshipID: relationship.id) }
        case "payment": if let relationship { PaymentFormScreen(relationshipID: relationship.id) }
        case "edit-payment": if let relationship { PaymentFormScreen(relationshipID: relationship.id, original: store.data.subscriptions.first { $0.kind == "payment" }) }
        case "library", "empty-library": ExerciseLibraryScreen()
        case "definition": DefinitionFormScreen()
        case "exercise-picker": ExercisePickerScreen { _ in }
        case "instruction": if let exercise = workout.exercises.first { InstructionScreen(exercise: exercise) }
        case "instruction-editor": if !workout.exercises.isEmpty { InstructionEditorScreen(exercise: $workout.exercises[0], relationshipID: relationship?.id ?? "") }
        case "reorder": ReppyExerciseOrderEditor(exercises: $workout.exercises)
        case "active", "finish": if !sessionID.isEmpty { ActiveWorkoutScreen(sessionID: sessionID) }
        case "structure": ActiveStructureScreen(workout: $workout, relationshipID: relationship?.id ?? "")
        case "telegram": TelegramConnectionScreen()
        case "design-kit": DesignKitScreen()
        case "numeric-sync": NumericSyncAuditScreen()
        default: EmptyView()
        }
    }
}
// Demo-only regression host: a server update must replace focused field text.
private struct NumericSyncAuditScreen: View {
    @State private var value: Double = 10
    @State private var pending = false
    var body: some View {
        ReppyPage(title: "Проверка синхронизации") {
            ReppyNumericField(title: "Повторы", value: $value, integer: true)
            ReppyButton(title: "Запланировать серверное обновление") { pending = true }
        }.task(id: pending) {
            guard pending else { return }
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled else { return }
            value = 20
        }
    }
}
// The simulator can complete an OTP flow without network requests or access to a real Keychain.
final class EmailAudit: SessionVault {
    static let configuration = AppConfiguration(url: URL(string: "https://audit.reppy.invalid")!, key: "sb_publishable_audit")
    private let id: String
    private let originalUser: [String: String]
    private var session: AuthSession?
    private var role: String?
    private var linked = false
    private var interruptEmail = ProcessInfo.processInfo.arguments.contains("--audit-email-dns")
    private var interruptPreview = ProcessInfo.processInfo.arguments.contains("--audit-preview-connection")
    private var limitVerification = ProcessInfo.processInfo.arguments.contains("--audit-verify-limit")
    private var interruptVerification = ProcessInfo.processInfo.arguments.contains("--audit-verify-service")

    init() {
        let args = ProcessInfo.processInfo.arguments
        let student = args.contains("--audit-legacy-student")
        let namespace = args.firstIndex(of: "--audit-namespace").flatMap { args.indices.contains($0 + 1) ? args[$0 + 1] : nil }
        id = namespace ?? "email-audit"
        if args.contains("--audit-unconfirmed-email") {
            originalUser = ["id": id, "email": "test@example.com"]
        } else if student {
            originalUser = ["id": id]
        } else {
            originalUser = ["id": id, "email": "legacy@users.reppy.invalid", "email_confirmed_at": "today"]
        }
        if args.contains("--audit-legacy-email") {
            role = student ? "student" : "trainer"
            session = AuthSession(access_token: "audit", refresh_token: "audit",
                                  user: .init(id: id, email: originalUser["email"], email_confirmed_at: originalUser["email_confirmed_at"]))
        } else { linked = true }
        if args.contains("--audit-resume-invitation") {
            invitationDraft = InvitationDraft(backend: Self.configuration.url, email: "test@example.com",
                token: String(repeating: "a", count: 64), name: "Анна Петрова Иванова", expiresAt: .now.addingTimeInterval(3600))
        }
    }

    var invitationDraft: InvitationDraft?
    func readInvitation() throws -> InvitationDraft? { invitationDraft }
    func saveInvitation(_ draft: InvitationDraft?) throws { invitationDraft = draft }
    func read() throws -> AuthSession? { session }
    func save(_ value: AuthSession?) throws { session = value }

    func reply(_ path: String, body: [String: Any]?) throws -> Data {
        let email = "test@example.com"
        let user = ["id": id, "email": email, "email_confirmed_at": "today"]
        let result: Any
        switch path {
        case "auth/v1/otp":
            if interruptEmail { interruptEmail = false; throw URLError(.cannotFindHost) }
            if body?["create_user"] as? Bool == false && invitationDraft == nil { role = "trainer" }
            result = [:] as [String: String]
        case "auth/v1/verify", "auth/v1/token":
            if limitVerification { limitVerification = false; throw EmailAuthError.rateLimited(seconds: 5) }
            if interruptVerification { interruptVerification = false; throw EmailAuthError.service }
            guard path == "auth/v1/token" || body?["token"] as? String == "123456" else { throw EmailAuthError.invalidCode }
            result = ["access_token": "audit", "refresh_token": "audit", "user": user] as [String: Any]
        case "auth/v1/user":
            result = linked ? user : originalUser
        case "functions/v1/link-email":
            if let code = body?["code"] as? String, code != "123456" { throw EmailAuthError.invalidCode }
            linked = body?["code"] as? String == "123456"
            result = ["status": linked ? "linked" : "sent"]
        case "rest/v1/rpc/get_student_invitation_preview":
            if ProcessInfo.processInfo.arguments.contains("--audit-preview-dns") { throw URLError(.dnsLookupFailed) }
            if interruptPreview { interruptPreview = false; throw URLError(.networkConnectionLost) }
            result = ["studentName": "Анна Петрова", "trainerName": "Алексей Смирнов",
                      "expiresAt": ReppyDate.timestamp(Date().addingTimeInterval(48 * 3600))]
        case "rest/v1/rpc/register_email_trainer", "rest/v1/rpc/accept_student_invitation":
            role = path.hasSuffix("trainer") ? "trainer" : "student"
            result = [:] as [String: String]
        case "rest/v1/rpc/create_student_with_invitation":
            result = ["token": String(repeating: "a", count: 64), "expiresAt": ReppyDate.timestamp(Date().addingTimeInterval(48 * 3600))]
        case "rest/v1/profiles":
            result = role.map { [["id": id, "role": $0, "display_name": "Анна Петрова"]] } ?? []
        default: result = [] as [String]
        }
        return try JSONSerialization.data(withJSONObject: result)
    }
}
#endif
