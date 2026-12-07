import SwiftUI

private struct FeedbackDraft: Codable { var mood: Mood?; var comment: String }

struct SessionResultScreen: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var sessionID: String
    var showsSuccessArt = false
    @State private var mood: Mood? = nil
    @State private var comment = ""
    @State private var initialized = false
    @State private var feedbackEditing = false
    @State private var confirmDelete = false
    var body: some View {
        ReppyPage(back: true, title: "Результат тренировки") {
            if let session = store.data.sessions.first(where: { $0.id == sessionID }) {
                if showsSuccessArt && session.completed_at != nil { ReppyWorkoutSuccessArt() }
                let assignment = store.data.assignments.first { $0.id == session.assignment_id }
                // Keep the header tied to the scheduled workout day. A session may be
                // completed later when an overdue workout is opened from history.
                let displayDate = assignment?.scheduled_for ?? session.completed_at ?? session.started_at
                let state = session.completed_at == nil ? "Незавершённая тренировка" : "Завершённая тренировка"
                ReppyCaption(text: (store.isTrainer ? "\(assignment.flatMap { store.data.student(for: $0)?.name } ?? "Ученик") · " : "") + state)
                ReppyTitle(text: session.workout_snapshot.name)
                ReppyCaption(text: assignment.map { "По плану · " + $0.scheduleLabel } ?? ReppyDate.display(displayDate))
                let results = store.data.sessionResults(sessionID)
                ReppySessionSummary(session: session, results: results)
                if session.auto_completed == true { ReppyCaption(text: "Тренировка завершена автоматически.") }
                let charged = store.data.isSessionCharged(sessionID)
                if store.isTrainer, session.completed_at != nil {
                    ReppyChargeSummary(charged: charged)
                    ReppyButton(title: charged ? "Сделать бесплатной" : "Списать занятие", icon: "checkmark", disabled: store.busy) {
                        Task { await store.run { try await store.setSessionCharge(session, charged: !charged) } }
                    }
                }
                if session.mood != nil || !(session.comment ?? "").isEmpty { ReppyFeedbackSummary(mood: session.mood, comment: session.comment) }
                Group {
                    ReppyButton(title: session.mood == nil && (session.comment ?? "").isEmpty ? "Как прошла тренировка?" : "Изменить отзыв", icon: "square.and.pencil", compact: true) { feedbackEditing = true }
                }
                if store.isTrainer, let assignment {
                        ReppyLink(title: "Исправить результат", icon: "square.and.pencil") { ActiveWorkoutScreen(sessionID: sessionID, editingHistory: true) }
                        ReppyLink(title: "Повторить на другую дату", icon: "doc.on.doc") { AssignmentEditorScreen(repeatAssignment: assignment) }
                }
                let progressKeys = Set(assignment.map { store.progressGroups(relationshipIDs: [$0.relationship_id]).map(\.id) } ?? [])
                ForEach(Array(session.workout_snapshot.exercises.enumerated()), id: \.element.id) { index, exercise in
                    ReppyResultExerciseCard(exercise: exercise, results: results, number: index + 1, relationshipID: progressKeys.contains(exercise.progressKey) ? assignment?.relationship_id : nil)
                }
                if store.isTrainer, let assignment {
                    ReppyLink(title: "Прогресс по упражнениям", icon: "chart.xyaxis.line") { ProgressScreen(relationshipID: assignment.relationship_id) }
                    ReppyButton(title: "Удалить тренировку", icon: "trash", kind: .danger, disabled: store.busy) { confirmDelete = true }
                }
            } else { ReppyEmpty(title: "Результат не найден", message: "Обнови данные и вернись к истории.") }
        }.onAppear {
            guard !initialized else { return }; initialized = true
            if let draft: FeedbackDraft = store.restoreDraft(key: "feedback:\(sessionID)") { mood = draft.mood; comment = draft.comment }
            else if let session = store.data.sessions.first(where: { $0.id == sessionID }) { mood = session.mood; comment = session.comment ?? "" }
        }.onChange(of: mood) { _, _ in saveDraft() }.onChange(of: comment) { _, _ in saveDraft() }
            .sheet(isPresented: $feedbackEditing) {
                NavigationStack {
                    ReppyPage(back: true, title: "Отзыв") {
                        ReppyPicker(title: "Самочувствие", selection: $mood) {
                            Text("Без оценки").tag(nil as Mood?)
                            ForEach(Mood.allCases, id: \.self) { Text($0.title).tag(Optional($0)) }
                        }
                        ReppyField(title: "Комментарий", text: $comment, multiline: true, characterLimit: 280)
                    }.reppyFormActions(saveLabel: "Сохранить обратную связь", busy: store.busy, hasChanges: mood != store.data.sessions.first { $0.id == sessionID }?.mood || comment != (store.data.sessions.first { $0.id == sessionID }?.comment ?? ""), save: {Task {
                            guard let session = store.data.sessions.first(where: { $0.id == sessionID }) else { return }
                            if await store.run({
                                try await store.saveFeedback(session, mood: mood, comment: comment)
                                try DraftStorage.remove(account: store.accountKey, key: "feedback:\(sessionID)")
                            }) { feedbackEditing = false }
                        }}, discard: {
                            feedbackEditing = false
                            if let session = store.data.sessions.first(where: { $0.id == sessionID }) { mood = session.mood; comment = session.comment ?? "" }
                            do { try DraftStorage.remove(account: store.accountKey, key: "feedback:\(sessionID)") } catch { store.present(error) }})
                }.presentationCornerRadius(ReppyMetrics.modalRadius)
            }
            .alert("Удалить завершённую тренировку?", isPresented: $confirmDelete) {
                Button("Удалить тренировку", role: .destructive) { Task {
                    guard let assignment = store.data.assignments.first(where: { $0.id == store.data.sessions.first(where: { $0.id == sessionID })?.assignment_id }) else { return }
                    if await store.run({ try await store.deleteAssignment(assignment) }) { dismiss() }
                } }
                Button("Отмена", role: .cancel) {}
            } message: { Text("Если занятие списано, оно вернётся в абонемент ученика.") }
    }
    private func saveDraft() {
        guard initialized, feedbackEditing else { return }
        do { try DraftStorage.save(FeedbackDraft(mood: mood, comment: comment), account: store.accountKey, key: "feedback:\(sessionID)") } catch { store.present(error) }
    }
}
