import SwiftUI
import Charts

struct ReppyProgressChart: View {
    var points: [ProgressPoint]
    var metric: String
    var unit: String
    @State private var selectedID: String?
    private let timeline: ProgressTimeline
    private let accessibilitySummary: String
    private let mainRepetitionMaximum: Double?
    private let bestSetRepetitions: [String: Double]
    private let bestSetRepetitionMaximum: Double?
    init(points: [ProgressPoint], metric: String, unit: String) {
        self.points = points; self.metric = metric; self.unit = unit
        let timeline = ProgressTimeline(points: points)
        self.timeline = timeline
        if unit == MeasureType.reps.label {
            self.mainRepetitionMaximum = timeline.points.lazy.map { metric == "max" ? $0.maximum : $0.total }.max() ?? 0
        } else {
            self.mainRepetitionMaximum = nil
        }
        if points.first?.exercise.loadMode == .external && points.first?.exercise.measureType == .reps {
            self.bestSetRepetitions = timeline.points.reduce(into: [:]) { repetitions, point in
                repetitions[point.id] = Double(point.bestSet?.actual_reps ?? 0)
            }
        } else {
            self.bestSetRepetitions = [:]
        }
        self.bestSetRepetitionMaximum = bestSetRepetitions.values.max()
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
    private var selected: ProgressPoint? { ordered.first { $0.id == selectedID } ?? ordered.last }
    private func plottedDate(_ point: ProgressPoint) -> Date {
        guard monthly else { return point.date }
        return Calendar.current.dateInterval(of: .month, for: point.date)?.start ?? point.date
    }

    @AxisContentBuilder private var dateAxis: some AxisContent {
        AxisMarks(values: .automatic(desiredCount: 3)) {
            AxisGridLine()
            AxisValueLabel(format: monthly ? .dateTime.month(.abbreviated) : .dateTime.day().month(.abbreviated),
                           anchor: .top, collisionResolution: .greedy).foregroundStyle(ReppyTheme.text)
        }
    }

    @AxisContentBuilder private func valueMarks(_ values: AxisMarkValues) -> some AxisContent {
        AxisMarks(values: values) { tick in
            AxisGridLine()
            if let number = tick.as(Double.self) {
                AxisValueLabel {
                    ZStack(alignment: .leading) {
                        // Reserve the same space for both axes, including at larger type sizes.
                        if bestSetRepetitionMaximum != nil { Text("8888").hidden().accessibilityHidden(true) }
                        Text(number, format: .number)
                    }.monospacedDigit().foregroundStyle(ReppyTheme.text)
                }
            }
        }
    }

    @ViewBuilder private func valueScale<Content: View>(
        repetitionMaximum: Double?,
        @ViewBuilder content: () -> Content
    ) -> some View {
        if let repetitionMaximum {
            let step = max(1, ceil(repetitionMaximum * 1.1 / 2))
            let upperBound = 2 * step
            content()
                .chartYScale(domain: 0...upperBound)
                .chartYAxis { valueMarks(.stride(by: step)) }
        } else {
            content().chartYAxis { valueMarks(.automatic(desiredCount: 4)) }
        }
    }

    @ChartContentBuilder private func seriesMarks(
        selected: ProgressPoint?,
        label: String,
        color: Color,
        value: @escaping (ProgressPoint) -> Double
    ) -> some ChartContent {
        if let selected {
            RuleMark(x: .value("Выбранное занятие", plottedDate(selected)))
                .foregroundStyle(ReppyTheme.secondary)
                .zIndex(-1)
        }
        ForEach(ordered) { point in
            LineMark(x: .value("Дата", plottedDate(point)), y: .value(label, value(point)))
                .foregroundStyle(color)
                .symbol(.circle)
                .symbolSize(22)
        }
        if let selected {
            let marker = PointMark(x: .value("Дата", plottedDate(selected)), y: .value(label, value(selected)))
            marker
                .symbolSize(84)
                .foregroundStyle(ReppyTheme.surface)
                .symbol(.circle)
                .zIndex(1)
                .accessibilityHidden(true)
            marker
                .symbolSize(84)
                .foregroundStyle(color)
                .symbol(BasicChartSymbolShape.circle.strokeBorder(lineWidth: 1.5))
                .zIndex(2)
                .accessibilityHidden(true)
        }
    }

    private func selectionGesture(_ proxy: ChartProxy) -> some Gesture {
        func select(_ x: CGFloat) {
            guard let date: Date = proxy.value(atX: x) else { return }
            selectedID = ordered.min { abs(plottedDate($0).timeIntervalSince(date)) < abs(plottedDate($1).timeIntervalSince(date)) }?.id
        }
        return SpatialTapGesture().onEnded { select($0.location.x) }
            .simultaneously(with: DragGesture(minimumDistance: 20).onChanged { drag in
                if abs(drag.translation.width) > abs(drag.translation.height) { select(drag.location.x) }
            })
    }

    var body: some View {
        let ordered = timeline.points
        let selected = ordered.first { $0.id == selectedID } ?? ordered.last
        if monthly { ReppyCaption(text: "По месяцам · последнее занятие месяца") }
        valueScale(repetitionMaximum: mainRepetitionMaximum) {
            Chart {
                seriesMarks(selected: selected, label: unit, color: ReppyTheme.trendUp) { point in
                    metric == "max" ? point.maximum : point.total
                }
            }
        }.chartXAxis { dateAxis }
            .chartYAxisLabel { Text(unit).foregroundStyle(ReppyTheme.text) }.frame(height: 180)
            .chartGesture { selectionGesture($0) }
            .accessibilityLabel("График прогресса, \(unit)")
            .accessibilityValue(accessibilitySummary)
        if let bestSetRepetitionMaximum {
            valueScale(repetitionMaximum: bestSetRepetitionMaximum) {
                Chart {
                    seriesMarks(selected: selected, label: "Повторы", color: ReppyTheme.trendDown) { point in
                        bestSetRepetitions[point.id] ?? 0
                    }
                }
            }.chartXAxis { dateAxis }
                .chartYAxisLabel { Text(MeasureType.reps.label).foregroundStyle(ReppyTheme.text) }.frame(height: 120)
                .chartGesture { selectionGesture($0) }
                .accessibilityLabel("Повторы подхода с показанным весом")
                .accessibilityIdentifier("progress-repetition-chart")
        }
        if let selected {
            let completed = selected.date.formatted(date: .abbreviated, time: .omitted) + " · Завершено в " + selected.date.formatted(date: .omitted, time: .shortened)
            HStack(spacing: ReppyMetrics.space12) {
                Button { move(-1) } label: { ReppyToolbarIcon(icon: "chevron.left") }
                    .disabled(selected.id == ordered.first?.id).accessibilityLabel("Предыдущее занятие").accessibilityIdentifier("progress-previous-session")
                Text(monthly ? selected.date.formatted(.dateTime.month(.wide).year()) : completed)
                    .font(.subheadline.weight(.medium)).multilineTextAlignment(.center).frame(maxWidth: .infinity).accessibilityIdentifier("progress-selected-date")
                Button { move(1) } label: { ReppyToolbarIcon(icon: "chevron.right") }
                    .disabled(selected.id == ordered.last?.id).accessibilityLabel("Следующее занятие").accessibilityIdentifier("progress-next-session")
            }.buttonStyle(.plain)
            if monthly { ReppyCaption(text: completed) }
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
