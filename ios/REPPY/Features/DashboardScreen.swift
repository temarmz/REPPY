import SwiftUI

struct DashboardScreen: View {
    @EnvironmentObject private var store: AppStore
    @AppStorage("showAllScheduleDays") private var showAllDays = false
    @State private var emailOpen = false
    @State private var linkedAccount: String?
    @ViewBuilder private var emailPrompt: some View {
        if let linkedAccount, let user = store.api?.session?.user, linkedAccount == user.id,
           linkedAccount == store.profile?.id, let email = user.confirmedEmail {
            ReppyCard {
                ReppyStack(compact: true) {
                    ReppyHeading(text: "Почта привязана")
                    ReppyText(text: email)
                }
            }
        } else if let account = store.emailPromptAccount {
            EmailLinkPrompt(account: account) { emailOpen = true }
                .id(account)
                .disabled(store.busy)
        }
    }

    private func upcoming(today: String, horizon: String) -> [Assignment] {
        let activeSessionAssignments = Set(store.data.sessions.map(\.assignment_id))
        let ownRelationshipIDs = store.ownRelationshipIDs
        let isTrainer = store.isTrainer
        return store.data.assignments.filter { assignment in
            (isTrainer || assignment.status == "assigned") && (isTrainer || ownRelationshipIDs.contains(assignment.relationship_id)) &&
            (assignment.scheduled_for >= today || assignment.format == .online || activeSessionAssignments.contains(assignment.id)) && assignment.scheduled_for <= horizon
        }.sorted { ($0.scheduled_for, $0.scheduled_time ?? "24:00", $0.id) < ($1.scheduled_for, $1.scheduled_time ?? "24:00", $1.id) }
    }
    var body: some View {
        ReppyPage(lazyContent: true) {
            let todayDate = Date()
            let today = ReppyDate.day(todayDate)
            let horizon = ReppyDate.day(Calendar.current.date(byAdding: .day, value: 14, to: todayDate)!)
            let upcoming = upcoming(today: today, horizon: horizon)
            let byDay = Dictionary(grouping: upcoming, by: \.scheduled_for)
            let started = Set(store.data.sessions.filter { $0.completed_at == nil }.map(\.assignment_id))
            if store.isTrainer {
                let activeToday = byDay[today, default: []].contains { started.contains($0.id) }
                if !activeToday { emailPrompt }
                if store.data.students.isEmpty {
                    ReppyLink(title: "Пригласить ученика", icon: "plus", kind: .primary) { InviteStudentScreen() }
                }
                ForEach(store.data.assignments.filter { $0.reschedule_requested_at != nil }) { assignment in
                    ReppyCard {
                        ReppyHeading(text: "Запрос переноса")
                        ReppyText(text: store.data.student(for: assignment)?.name ?? "Ученик")
                        ReppyCaption(text: "\(ReppyDate.display(assignment.reschedule_scheduled_for ?? "")) · \(String((assignment.reschedule_scheduled_time ?? "").prefix(5)))")
                        ReppyLink(title: assignment.workout_snapshot.name) { AssignmentScreen(assignmentID: assignment.id) }
                    }
                }
                ReppyScheduleHeader(date: todayDate, today: true) {
                    if store.data.students.isEmpty { InviteStudentScreen() } else { AssignmentEditorScreen() }
                }
                if byDay[today, default: []].isEmpty { ReppyCaption(text: "Тренировок нет") }
                ForEach(byDay[today, default: []]) { AssignmentAgendaRow(assignment: $0, schedule: true) }
                if activeToday { emailPrompt }
                ReppyRow {
                    ReppyStack(compact: true) { ReppyHeading(text: "Дальше"); ReppyCaption(text: "Ближайшие две недели") }
                    ReppyToggle(title: "Все дни", value: $showAllDays).fixedSize(horizontal: true, vertical: false)
                }
                if !showAllDays && !upcoming.contains(where: { $0.scheduled_for > today }) {
                    ReppyEmpty(title: "Остальные дни свободны", message: "На ближайшие две недели больше ничего не назначено.", icon: "calendar")
                }
                ForEach(1...14, id: \.self) { offset in
                    let day = Calendar.current.date(byAdding: .day, value: offset, to: todayDate)!
                    let planned = byDay[ReppyDate.day(day), default: []]
                    if showAllDays || !planned.isEmpty {
                        ReppyStack {
                            ReppyScheduleHeader(date: day, actionLabel: "Назначить ученика на \(ReppyDate.display(ReppyDate.day(day)))") {
                                if store.data.students.isEmpty { InviteStudentScreen() } else { AssignmentEditorScreen(initialDate: day) }
                            }
                            ForEach(planned) { AssignmentAgendaRow(assignment: $0, schedule: true) }
                        }
                    }
                }
            } else {
                let waiting = upcoming.filter { !started.contains($0.id) }
                let studentUpcoming = upcoming.filter { started.contains($0.id) } + waiting.filter { $0.scheduled_for >= today } + waiting.filter { $0.scheduled_for < today }
                let hasActive = studentUpcoming.first.map { started.contains($0.id) } ?? false
                if !hasActive { emailPrompt }
                if store.ownRelationshipIDs.count == 1 && !store.ownSubscriptions.isEmpty {
                    NavigationLink { ProfileScreen() } label: { ReppyBalanceSummary(balance: store.ownBalance) }.buttonStyle(.plain).accessibilityLabel("Абонемент: открыть профиль")
                }
                if store.ownRelationshipIDs.count > 1 {
                    ReppyLink(title: "\(store.ownBalance) занятий у \(store.ownRelationshipIDs.count) тренеров", icon: "person.2") { ProfileScreen() }
                }
                if let first = studentUpcoming.first { AssignmentCard(assignment: first, focus: true) }
                else { ReppyEmpty(title: "Две недели свободны", message: "На ближайшие две недели тренер пока ничего не назначил.", icon: "sun.max") }
                if hasActive { emailPrompt }
                ExerciseProgressSummary(relationshipIDs: store.ownRelationshipIDs, hideEmpty: true, compact: true)
                if studentUpcoming.count > 1 {
                    ReppyHeading(text: "Следующие тренировки")
                    ForEach(Array(studentUpcoming.dropFirst())) { AssignmentAgendaRow(assignment: $0) }
                }
            }
        }.refreshable { await store.reload() }
            .sheet(isPresented: $emailOpen) {
                EmailLinkScreen { linkedAccount = store.api?.session?.user.id }
            }
            .onDisappear { linkedAccount = nil }
    }
}

private struct EmailLinkPrompt: View {
    @AppStorage private var postponed: Bool
    let open: () -> Void

    init(account: String, open: @escaping () -> Void) {
        _postponed = AppStorage(wrappedValue: false, "emailLinkPostponed." + account.lowercased())
        self.open = open
    }

    var body: some View {
        if !postponed {
            ReppyCard {
                ReppyStack(compact: true) {
                    ReppyHeading(text: "Добавь почту для входа")
                    ReppyCaption(text: "Тренировки и история сохранятся.")
                }
                ReppyActionGroup {
                    ReppyButton(title: "Привязать почту", kind: .primary, compact: true, action: open)
                    ReppyButton(title: "Позже", compact: true) { postponed = true }
                }
            }
        }
    }
}
struct AssignmentAgendaRow: View {
    @EnvironmentObject private var store: AppStore
    var assignment: Assignment
    private var currentWorkout: Workout { store.data.session(for: assignment.id)?.workout_snapshot ?? assignment.workout_snapshot }
    var card = true
    var schedule = false
    var dayContext = false
    private var subtitle: String {
        let when = dayContext ? (assignment.format == .online ? "Онлайн · в удобное время" : String((assignment.scheduled_time ?? "—").prefix(5))) : assignment.scheduleLabel
        let session = store.data.session(for: assignment.id)
        let details = [session?.mood?.title].compactMap { $0 }.filter { !$0.isEmpty }
        let base = store.isTrainer ? "\(when) · \(currentWorkout.name)" : "\(when) · \(store.data.trainerName(for: assignment.relationship_id) ?? "Тренер")"
        return ([base] + details).joined(separator: " · ")
    }
    var body: some View {
        if schedule {
            ReppyScheduleLink(name: store.data.student(for: assignment)?.name ?? "Ученик", workout: currentWorkout.name,
                time: assignment.format == .online ? "Онлайн" : String((assignment.scheduled_time ?? "—").prefix(5)), completed: assignment.status == "completed") {
                destination
            }
        } else {
            ReppyAgendaLink(title: store.isTrainer ? store.data.student(for: assignment)?.name ?? "Ученик" : currentWorkout.name,
                subtitle: subtitle, completed: assignment.status == "completed", card: card, comment: store.data.session(for: assignment.id)?.comment) {
                destination
            }
        }
    }
    @ViewBuilder private var destination: some View {
        if let session = store.data.session(for: assignment.id), session.completed_at != nil { SessionResultScreen(sessionID: session.id) }
        else { AssignmentScreen(assignmentID: assignment.id) }
    }
}
struct AssignmentCard: View {
    @EnvironmentObject private var store: AppStore
    var assignment: Assignment
    private var currentWorkout: Workout { store.data.session(for: assignment.id)?.workout_snapshot ?? assignment.workout_snapshot }
    var focus = false
    private var progress: (completed: Int, total: Int)? {
        guard let session = store.data.session(for: assignment.id), session.completed_at == nil else { return nil }
        let results = store.data.sessionResults(session.id)
        return (results.filter(\.completed).count, results.count)
    }
    var body: some View {
        if focus {
        ReppyWorkoutFocus(name: currentWorkout.name, schedule: assignment.scheduleLabel + (store.ownRelationshipIDs.count > 1 ? " · \(store.data.trainerName(for: assignment.relationship_id) ?? "Тренер")" : ""),
            preview: currentWorkout.exercises.prefix(3).map(\.name).joined(separator: " · "), completed: assignment.status == "completed", progress: progress) {
            if let session = store.data.session(for: assignment.id), session.completed_at != nil { SessionResultScreen(sessionID: session.id) }
            else { AssignmentScreen(assignmentID: assignment.id) }
        }
        } else {
            ReppyCard {
                if store.isTrainer { ReppyCaption(text: store.data.student(for: assignment)?.name ?? "Ученик") }
                ReppyCaption(text: assignment.scheduleLabel)
                ReppyTitle(text: currentWorkout.name)
                ReppyText(text: currentWorkout.exercises.prefix(3).map(\.name).joined(separator: " · "), tone: .secondary)
                if let progress {
                    ReppyProgressBar(completed: progress.completed, total: progress.total)
                    ReppyCaption(text: "Тренировка начата")
                }
                ReppyLink(title: assignment.status == "completed" ? "Посмотреть результат" : "Посмотреть тренировку", icon: "calendar", kind: .primary) {
                    if let session = store.data.session(for: assignment.id), session.completed_at != nil { SessionResultScreen(sessionID: session.id) }
                    else { AssignmentScreen(assignmentID: assignment.id) }
                }
            }
        }
    }
}
