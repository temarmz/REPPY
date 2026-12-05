import SwiftUI

struct CalendarScreen: View {
    @EnvironmentObject private var store: AppStore
    @State private var date = Date()
    private var assignments: [Assignment] { store.data.assignments.filter { store.isTrainer || store.ownRelationshipIDs.contains($0.relationship_id) } }
    var body: some View {
        ReppyPage {
            MonthCalendar(date: $date, counts: Dictionary(grouping: assignments, by: \.scheduled_for).mapValues(\.count), selectFirstDayOnMonthChange: true, showToday: true)
            if store.isTrainer && ReppyDate.day(date) >= ReppyDate.day() {
                ReppyScheduleHeader(date: date, compactDate: true) { CalendarRecipientScreen(date: date) }
            } else { ReppyHeading(text: date.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(Locale(identifier: "ru_RU")))) }
            let selected = assignments.filter { $0.scheduled_for == ReppyDate.day(date) }.sorted { ($0.scheduled_time ?? "24:00", $0.id) < ($1.scheduled_time ?? "24:00", $1.id) }
            if selected.isEmpty { ReppyEmpty(title: "Свободный день", message: "На эту дату тренировки не назначены.", icon: "calendar") }
            ForEach(selected) { assignment in AssignmentAgendaRow(assignment: assignment, dayContext: true) }
            if !store.isTrainer { ReppyLink(title: "История тренировок", icon: "clock.arrow.circlepath") { HistoryScreen(relationshipID: nil, back: true) } }
        }.refreshable { await store.reload() }
    }
}

private struct CalendarRecipientScreen: View {
    @EnvironmentObject private var store: AppStore
    let date: Date
    var body: some View {
        ReppyPage(back: true, title: "Выбрать ученика") {
            let active = store.data.relationships.filter { $0.status == "active" }
            if active.isEmpty { ReppyEmpty(title: "Нет подключённых учеников", message: "Сначала ученик должен принять приглашение.", icon: "person.2") }
            ForEach(active) { relationship in
                if let student = store.data.students.first(where: { $0.id == relationship.student_id }) {
                    ReppyLink(title: student.name, icon: "person") {
                        StudentAssignmentPickerScreen(relationshipID: relationship.id, initialDate: date)
                    }
                }
            }
        }
    }
}
