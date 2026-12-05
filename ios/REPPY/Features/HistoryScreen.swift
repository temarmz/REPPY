import SwiftUI

struct HistoryScreen: View {
    @EnvironmentObject private var store: AppStore
    var relationshipID: String?
    var back = false
    var body: some View {
        ReppyPage(back: back, lazyContent: true, title: "История тренировок") {
            if store.isTrainer, let relationshipID, let relationship = store.data.relationships.first(where: { $0.id == relationshipID }), let student = store.data.students.first(where: { $0.id == relationship.student_id }) { ReppyCaption(text: student.name) }
            let assignments = store.data.assignments.filter {
                (store.isTrainer || store.ownRelationshipIDs.contains($0.relationship_id)) &&
                    (relationshipID == nil || $0.relationship_id == relationshipID)
            }
            let byID = Dictionary(uniqueKeysWithValues: assignments.map { ($0.id, $0) })
            let sessions = store.data.sessions.filter { $0.completed_at != nil && byID[$0.assignment_id] != nil }
                .sorted(by: WorkoutSession.newestFirst)
            if sessions.isEmpty { ReppyEmpty(title: "История впереди", message: "Здесь появятся результаты завершённых тренировок.", icon: "clock.arrow.circlepath") }
            ForEach(sessions) { session in
                if let assignment = byID[session.assignment_id] {
                    let student = store.isTrainer && relationshipID == nil ? (store.data.student(for: assignment)?.name ?? "Ученик") + " · " : ""
                    ReppyAgendaLink(title: session.workout_snapshot.name,
                        subtitle: student + assignment.scheduleLabel + (session.mood.map { " · " + $0.title } ?? ""), completed: true) {
                            SessionResultScreen(sessionID: session.id)
                        }.accessibilityIdentifier("Посмотреть результат")
                }
            }
        }.refreshable { await store.reload() }
    }
}
struct ProgressScreen: View {
    @EnvironmentObject private var store: AppStore
    var relationshipID: String? = nil
    var relationshipIDs: Set<String>? = nil
    var exerciseKey: String? = nil
    var body: some View {
        ReppyPage(back: true, lazyContent: exerciseKey == nil, title: exerciseKey == nil ? "Все упражнения" : "Прогресс") {
            let scope = store.isTrainer ? (relationshipIDs ?? Set(relationshipID.map { [$0] } ?? [])) : store.ownRelationshipIDs
            if store.isTrainer, scope.count == 1, let relationship = store.data.relationships.first(where: { scope.contains($0.id) }), let student = store.data.students.first(where: { $0.id == relationship.student_id }) { ReppyCaption(text: student.name) }
            let groups = store.progressGroups(relationshipIDs: scope).filter { exerciseKey == nil || $0.id == exerciseKey }
            if exerciseKey != nil && groups.isEmpty { ReppyEmpty(title: "Пока мало данных", message: "Выполненные подходы появятся здесь после завершения тренировок.", icon: "chart.xyaxis.line") }
            if exerciseKey == nil {
                ExerciseProgressSummary(relationshipIDs: scope, showHeading: false)
            } else {
                ForEach(groups) { group in
                    ReppyCard {
                        ReppyHeading(text: group.exercise.name)
                        ReppyCaption(text: [group.exercise.equipment, group.exercise.loadMode.label]
                            .compactMap { $0 }.reduce(into: [String]()) { parts, value in if !parts.contains(value) { parts.append(value) } }.joined(separator: " · "))
                        let points = group.points.filter { $0.date > .distantPast && $0.date <= Date() }
                        ReppyCaption(text: "Всё время · \(points.count) \(ReppySubscriptionSummary.lessonWord(points.count))")
                        if points.isEmpty { ReppyCaption(text: "Для этого упражнения пока нет выполненных подходов.") }
                        else {
                            ReppyProgressChart(points: points, metric: "max", unit: group.exercise.loadMode == .external && group.exercise.measureType == .reps ? "кг" : group.exercise.measureType == .duration ? "сек." : MeasureType.reps.label)
                        }
                    }
                }
            }
        }
    }
}
