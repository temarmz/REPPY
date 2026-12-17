import SwiftUI

struct AssignmentScreen: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var assignmentID: String
    private struct ActiveSession: Identifiable, Hashable { let id: String }
    @State private var activeSession: ActiveSession?
    @State private var finishedSessionID: String?
    @State private var reschedule: Assignment?
    @State private var confirmDelete = false
    @ViewBuilder var body: some View {
        if let session = store.data.session(for: assignmentID), session.completed_at != nil {
            SessionResultScreen(sessionID: session.id, showsSuccessArt: session.id == finishedSessionID)
        } else { assignmentContent }
    }
    @ViewBuilder private var assignmentContent: some View {
        if #available(iOS 26, *) {
            assignmentPage.navigationDestination(item: $activeSession) { activeWorkout($0.id) }
        } else {
            // iOS 18 can stall when a workout is pushed from an already presented assignment.
            assignmentPage.fullScreenCover(item: $activeSession) { session in
                NavigationStack {
                    activeWorkout(session.id).toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button { activeSession = nil } label: { Image(systemName: "chevron.left") }
                                .accessibilityLabel("Назад")
                                .modifier(ReppySecondaryToolbarStyle())
                        }
                    }
                }
            }
        }
    }

    private func activeWorkout(_ sessionID: String) -> some View {
        ActiveWorkoutScreen(sessionID: sessionID, onCompleted: {
            finishedSessionID = sessionID
            activeSession = nil
        })
    }

    private var assignmentPage: some View {
        ReppyPage(back: true, title: "Тренировка") {
            if let assignment = store.data.assignments.first(where: { $0.id == assignmentID }) {
                let session = store.data.session(for: assignment.id)
                ReppyCaption(text: store.isTrainer ? "\(store.data.student(for: assignment)?.name ?? "Ученик") · \(assignment.statusLabel(sessions: store.data.sessions))" : assignment.statusLabel(sessions: store.data.sessions))
                if !store.isTrainer, let trainer = store.data.trainerName(for: assignment.relationship_id) { ReppyCaption(text: "Тренер: \(trainer)") }
                if !store.isTrainer && !store.data.overlappingAssignments(for: assignment).isEmpty { ReppyStatus(message: "На это время назначена ещё одна тренировка. Уточни расписание у тренеров.") }
                ReppyTitle(text: assignment.workout_snapshot.name)
                ReppyCaption(text: assignment.scheduleLabel)
                if assignment.status == "completed" || session?.completed_at != nil {
                    if let session { ReppyLink(title: "Посмотреть результат", icon: "checkmark.circle") { SessionResultScreen(sessionID: session.id) } }
                } else {
                    if assignment.canStart(as: store.profile?.role ?? .student, sessions: store.data.sessions) && store.data.balance(assignment.relationship_id) <= 0 { ReppyStatus(message: "Тренировку можно завершить в долг. Одно занятие спишется как обычно.") }
                    if assignment.reschedule_requested_at != nil {
                        ReppyCard {
                            ReppyHeading(text: store.isTrainer ? "Запрошен перенос" : "Новое время предложено")
                            ReppyText(text: "\(ReppyDate.display(assignment.reschedule_scheduled_for ?? "")) · \(String((assignment.reschedule_scheduled_time ?? "").prefix(5)))")
                            if store.isTrainer {
                                ReppyButton(title: "Подтвердить перенос", kind: .primary, disabled: store.busy) { Task { await store.run { try await store.decideReschedule(assignment, accept: true) } } }
                                ReppyButton(title: "Отклонить", disabled: store.busy) { Task { await store.run { try await store.decideReschedule(assignment, accept: false) } } }
                            } else { ReppyCaption(text: "Тренер подтвердит или отклонит новое время.") }
                        }
                    }
                    if assignment.canStart(as: store.profile?.role ?? .student, sessions: store.data.sessions) {
                        ReppyButton(title: session == nil ? "Начать тренировку" : "Продолжить тренировку", icon: "play", kind: .primary, disabled: store.busy) {
                            Task {
                                var startedSessionID: String?
                                if await store.run({ startedSessionID = try await store.startSession(assignment) }),
                                   let startedSessionID {
                                    activeSession = ActiveSession(id: startedSessionID)
                                }
                            }
                        }
                    } else {
                        ReppyCaption(text: assignment.scheduled_for < ReppyDate.day()
                            ? "Назначенный день уже прошёл. Свяжись с тренером, чтобы выбрать новое время."
                            : "Очную тренировку можно начать в назначенный день.")
                    }
                    if store.canRequestReschedule(assignment) {
                        ReppyButton(title: "Предложить другое время", icon: "calendar", disabled: store.busy) {
                            reschedule = assignment
                        }
                    }
                    if store.isTrainer && session == nil { ReppyLink(title: "Редактировать", icon: "pencil") { AssignmentEditorScreen(original: assignment) } }
                }
                if store.isTrainer { ReppyLink(title: "Повторить на другую дату", icon: "doc.on.doc") { AssignmentEditorScreen(repeatAssignment: assignment) } }
                ReppyHeading(text: session == nil ? "Упражнения" : "Упражнения по плану")
                if assignment.workout_snapshot.exercises.isEmpty { ReppyEmpty(title: "План пока пуст", message: "Тренер ещё не добавил упражнения.") }
                let progressKeys = Set(store.progressGroups(relationshipIDs: [assignment.relationship_id]).map(\.id))
                ForEach(Array(assignment.workout_snapshot.exercises.enumerated()), id: \.element.id) { index, exercise in
                    ReadOnlyExerciseCard(exercise: exercise, number: index + 1, relationshipID: store.isTrainer && progressKeys.contains(exercise.progressKey) ? assignment.relationship_id : nil)
                }
                if store.isTrainer {
                    ReppyButton(title: "Удалить тренировку", kind: .danger, disabled: store.busy) { confirmDelete = true }
                }
            } else { ReppyEmpty(title: "Тренировка не найдена", message: "Возможно, она была удалена на другом устройстве.") }
        }
            .sheet(item: $reschedule) { assignment in
                NavigationStack { RescheduleForm(assignment: assignment) }
            }
            .alert("Удалить тренировку?", isPresented: $confirmDelete) {
                Button("Удалить", role: .destructive) { Task {
                    if let assignment = store.data.assignments.first(where: { $0.id == assignmentID }), await store.run({ try await store.deleteAssignment(assignment) }) { dismiss() }
                } }
                Button("Отмена", role: .cancel) {}
            } message: { Text("Если занятие было списано, оно вернётся в абонемент.") }
    }
}

// Keep the initial schedule and both picker values in the same sheet lifetime.
private struct RescheduleForm: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    private let assignment: Assignment
    @State private var stale = false
    @State private var failed = false
    private let initialDate: Date
    private let initialTime: Date
    @State private var date: Date
    @State private var time: Date

    init(assignment: Assignment) {
        self.assignment = assignment
        let day = ReppyDate.fromDay(assignment.scheduled_for)
        let parts = (assignment.scheduled_time ?? "18:00").split(separator: ":").compactMap { Int($0) }
        let clock = Calendar.current.date(bySettingHour: parts.first ?? 18, minute: parts.dropFirst().first ?? 0, second: 0, of: day) ?? day
        initialDate = day
        initialTime = clock
        _date = State(initialValue: day)
        _time = State(initialValue: clock)
    }

    private var changed: Bool {
        let calendar = Calendar.current
        return !calendar.isDate(date, inSameDayAs: initialDate)
            || calendar.dateComponents([.hour, .minute], from: time) != calendar.dateComponents([.hour, .minute], from: initialTime)
    }

    private var outdated: Bool { stale || !store.canRequestReschedule(assignment) }
    private var clock: String { ReppyDate.format(time, pattern: "HH:mm") }
    private var past: Bool {
        ReppyDate.day(date) + " " + clock < ReppyDate.format(Date(), pattern: "yyyy-MM-dd HH:mm", zone: store.rescheduleZone(assignment))
    }

    var body: some View {
        ReppyPage(back: true, title: "Перенос") {
            if outdated {
                ReppyStatus(message: "Расписание изменилось. Открой актуальную тренировку.", error: true, actionTitle: "Вернуться к тренировке") {
                    Task { await store.reload(); dismiss() }
                }.disabled(store.busy)
            } else {
                ReppyText(text: "Предложи удобные дату и время. Тренер может подтвердить или отклонить запрос.", tone: .secondary)
                ReppyCard {
                    ReppyDateField(title: "Новая дата", date: $date)
                    ReppyDateField(title: "Новое время", date: $time, time: true)
                    if store.rescheduleZone(assignment).identifier != TimeZone.current.identifier {
                        ReppyCaption(text: "Часовой пояс занятия · " + store.rescheduleZone(assignment).identifier)
                    }
                    if changed && past { ReppyCaption(text: "Выбери дату и время, которые ещё не прошли.") }
                }.disabled(store.busy)
            }
        }.reppyFormActions(saveTitle: failed ? "Повторить" : "Отправить", saveLabel: failed ? "Повторить" : "Отправить тренеру",
            cancelIcon: true, showsSave: !outdated, disabled: !changed || past, busy: store.busy,
            hasChanges: changed && !outdated, allowsKeepDraft: false, save: {
                Task {
                    if await store.run({ try await store.requestReschedule(assignment, date: date, time: clock) }) {
                        dismiss()
                    } else if store.conflict {
                        stale = true
                        store.conflict = false
                        store.error = nil
                    } else { failed = true }
                }
            }, discard: { dismiss() })
    }
}
