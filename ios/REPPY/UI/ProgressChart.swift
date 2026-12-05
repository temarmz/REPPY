import SwiftUI
import Charts

struct ReppyProgressChart: View {
    var points: [ProgressPoint]
    var metric: String
    var unit: String
    @State private var selectedDate: Date?
    @State private var selectedID: String?
    private let timeline: ProgressTimeline
    private let accessibilitySummary: String
    init(points: [ProgressPoint], metric: String, unit: String) {
        self.points = points; self.metric = metric; self.unit = unit
        let timeline = ProgressTimeline(points: points)
        self.timeline = timeline
        self.accessibilitySummary = timeline.points.map { point in
            let value = metric == "max" ? point.maximum : point.total
            let unitLabel = unit == MeasureType.reps.label
                ? MeasureType.reps.amountUnit(ReppyValidation.integer(value))
                : unit
            return "\(point.date.formatted(date: .abbreviated, time: .omitted)): \(value.reppyNumber) \(unitLabel)"
        }.joined(separator: "; ")
    }
    private var ordered: [ProgressPoint] { timeline.points }
    private var monthly: Bool { timeline.monthly }
    private var showReps: Bool { points.first?.exercise.loadMode == .external && points.first?.exercise.measureType == .reps }
    private var selected: ProgressPoint? { ordered.first { $0.id == selectedID } ?? ordered.last }
    @AxisContentBuilder private var dateAxis: some AxisContent {
        AxisMarks(values: .automatic(desiredCount: 3)) {
            AxisGridLine()
            AxisValueLabel(format: monthly ? .dateTime.month(.abbreviated) : .dateTime.day().month(.abbreviated),
                           anchor: .top, collisionResolution: .greedy).foregroundStyle(ReppyTheme.text)
        }
    }

    @AxisContentBuilder private func valueAxis(repetitions: Bool) -> some AxisContent {
        AxisMarks(values: repetitions ? .automatic(minimumStride: 1.0, desiredCount: 4) : .automatic(desiredCount: 4)) {
            AxisGridLine()
            AxisValueLabel().foregroundStyle(ReppyTheme.text)
        }
    }

    var body: some View {
        let ordered = timeline.points
        let selected = ordered.first { $0.id == selectedID } ?? ordered.last
        if monthly { ReppyCaption(text: "По месяцам · последнее занятие месяца") }
        Chart(ordered) { point in
            LineMark(x: .value("Дата", point.date), y: .value(unit, metric == "max" ? point.maximum : point.total)).foregroundStyle(ReppyTheme.trendUp).symbol(.circle)
            if point.id == selected?.id { RuleMark(x: .value("Выбранное занятие", point.date)).foregroundStyle(ReppyTheme.secondary) }
        }.chartXAxis { dateAxis }.chartYAxis { valueAxis(repetitions: unit == MeasureType.reps.label) }
            .chartYAxisLabel { Text(unit).foregroundStyle(ReppyTheme.text) }.frame(height: 180)
            .chartXSelection(value: $selectedDate)
            .onChange(of: selectedDate) { _, date in
                if let date { selectedID = ordered.min { abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date)) }?.id }
            }
            .accessibilityLabel("График прогресса, \(unit)")
            .accessibilityValue(accessibilitySummary)
        if showReps {
            Chart(ordered) { point in
                LineMark(x: .value("Дата", point.date), y: .value("Повторы", point.bestSet?.actual_reps ?? 0))
                    .foregroundStyle(ReppyTheme.trendDown).symbol(.circle)
                if point.id == selected?.id { RuleMark(x: .value("Выбранное занятие", point.date)).foregroundStyle(ReppyTheme.secondary) }
            }.chartXAxis { dateAxis }.chartYAxis { valueAxis(repetitions: true) }
                .chartYAxisLabel { Text(MeasureType.reps.label).foregroundStyle(ReppyTheme.text) }.frame(height: 120)
                .chartXSelection(value: $selectedDate)
                .accessibilityLabel("Повторы подхода с показанным весом")
        }
        if let selected {
            HStack(spacing: ReppyMetrics.space12) {
                Button { move(-1) } label: { ReppyToolbarIcon(icon: "chevron.left") }
                    .disabled(selected.id == ordered.first?.id).accessibilityLabel("Предыдущее занятие").accessibilityIdentifier("progress-previous-session")
                Text(monthly ? selected.date.formatted(.dateTime.month(.wide).year()) : selected.date.formatted(date: .abbreviated, time: .shortened))
                    .font(.subheadline.weight(.medium)).multilineTextAlignment(.center).frame(maxWidth: .infinity).accessibilityIdentifier("progress-selected-date")
                Button { move(1) } label: { ReppyToolbarIcon(icon: "chevron.right") }
                    .disabled(selected.id == ordered.last?.id).accessibilityLabel("Следующее занятие").accessibilityIdentifier("progress-next-session")
            }.buttonStyle(.plain)
            if monthly { ReppyCaption(text: selected.date.formatted(date: .abbreviated, time: .shortened)) }
            let blocks = selected.session.workout_snapshot.exercises.filter { $0.progressKey == selected.exercise.progressKey }
            let resultsByBlock = Dictionary(grouping: selected.results, by: \.exercise_instance_id)
            ForEach(Array(blocks.enumerated()), id: \.element.id) { index, exercise in
                if let results = resultsByBlock[exercise.id] {
                    if blocks.count > 1 { ReppyCaption(text: "Блок \(index + 1)") }
                    ForEach(results.sorted { $0.set_number < $1.set_number }) { result in
                        ReppySetSummaryRow(number: result.set_number, value: exercise.setLabel(amount: result.actual_reps, weight: result.actual_weight))
                    }
                }
            }
            ReppyLink(title: "Открыть тренировку") { SessionResultScreen(sessionID: selected.session.id) }
        }
        if points.count == 1 { ReppyCaption(text: "Для динамики нужно ещё одно занятие.") }
    }
    private func move(_ offset: Int) {
        guard let selected, let index = ordered.firstIndex(where: { $0.id == selected.id }), ordered.indices.contains(index + offset) else { return }
        selectedID = ordered[index + offset].id
    }
}
