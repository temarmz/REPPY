import SwiftUI

struct ReppyPage<Content: View>: View {
    var back = false
    var nativeList = false
    var lazyContent = false
    var compactList = false
    var title: String? = nil
    var onConflictReload: (() -> Void)? = nil
    @EnvironmentObject private var store: AppStore
    @State private var discardDraft = false
    @ViewBuilder var content: () -> Content
    var body: some View {
        Group {
            if nativeList {
                List { pageContent }.scrollContentBackground(.hidden)
                    .contentMargins(.top, compactList ? ReppyMetrics.space8 : ReppyMetrics.space16, for: .scrollContent)
            } else if lazyContent {
                ScrollView { LazyVStack(alignment: .leading, spacing: ReppyMetrics.cardGap) { pageContent }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(ReppyMetrics.pageInset) }
            } else {
                ScrollView { VStack(alignment: .leading, spacing: ReppyMetrics.cardGap) { pageContent }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(ReppyMetrics.pageInset) }
            }
        }.onAppear { ActivityLog.record(back ? "screen.detail" : "screen.root") }.scrollDismissesKeyboard(.interactively).background(ReppyTheme.background)
            .safeAreaInset(edge: .top, spacing: 0) {
                if let error = store.error, !store.conflict, store.failedDraft == nil {
                    if store.profile != nil {
                        ReppyToast(message: error, onClose: { store.error = nil }, actionTitle: "Сверить данные") {
                            Task { await store.reload() }
                        }.disabled(store.busy)
                            .padding(.horizontal, ReppyMetrics.pageInset).padding(.top, ReppyMetrics.space8)
                    } else {
                        ReppyToast(message: error, actionTitle: "Закрыть") { store.error = nil }
                            .padding(.horizontal, ReppyMetrics.pageInset).padding(.top, ReppyMetrics.space8)
                    }
                }
            }
            .modifier(ReppyPageNavigationTitle(title: title ?? (!back && store.profile != nil ? "REPPY" : nil)))
            .toolbarColorScheme(nil, for: .navigationBar)
            .toolbar {
                if !back && store.profile != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        NavigationLink { ProfileScreen() } label: {
                            Image(systemName: "person.crop.circle")
                        }.accessibilityLabel("Профиль")
                    }
                }
                ReppyKeyboardToolbar()
            }
            .confirmationDialog("Удалить нечитабельный локальный черновик? Сохранённые на сервере данные останутся доступны.", isPresented: $discardDraft, titleVisibility: .visible) {
                Button("Удалить черновик", role: .destructive) { store.discardFailedDraft() }
                Button("Оставить файл", role: .cancel) {}
            }
    }
    @ViewBuilder private var pageContent: some View {
        if !store.workoutNetworkAvailable { ReppyStatus(message: "Нет сети. Несохранённый прогресс останется в черновике на этом iPhone.") }
        if let error = store.error, store.conflict || store.failedDraft != nil {
            ReppyStatus(message: error, error: true, actionTitle: store.failedDraft != nil ? "Отбросить нечитабельный черновик" : store.conflict ? "Загрузить актуальные данные" : "Закрыть сообщение") {
                if store.failedDraft != nil { discardDraft = true }
                else if store.conflict {
                    if let onConflictReload { onConflictReload() }
                    else { Task { await store.reload() } }
                } else { store.error = nil }
            }
        }
        content()
    }

}
private struct ReppyPageNavigationTitle: ViewModifier {
    var title: String?
    @ViewBuilder func body(content: Content) -> some View {
        if let title { content.navigationTitle(title).navigationBarTitleDisplayMode(.inline) }
        else { content }
    }
}
struct ReppyCard<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: ReppyMetrics.space16, content: content).frame(maxWidth: .infinity, alignment: .leading)
            .padding(ReppyMetrics.space16).background(ReppyTheme.surface, in: RoundedRectangle(cornerRadius: ReppyMetrics.cardRadius))
    }
}
struct ReppyStack<Content: View>: View {
    var compact = false
    @ViewBuilder var content: () -> Content
    var body: some View { VStack(alignment: .leading, spacing: compact ? ReppyMetrics.space8 : ReppyMetrics.space16, content: content).frame(maxWidth: .infinity, alignment: .leading) }
}
struct ReppyRow<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var alignment: VerticalAlignment = .center
    @ViewBuilder var content: () -> Content
    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: ReppyMetrics.space12)) : AnyLayout(HStackLayout(alignment: alignment, spacing: ReppyMetrics.space12))
        layout { content() }
    }
}
struct ReppyTitle: View {
    var text: String
    var subtitle: String? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text).reppyTypography(.title).fixedSize(horizontal: false, vertical: true)
            if let subtitle { Text(subtitle).font(.body).foregroundStyle(ReppyTheme.secondary) }
        }.accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    }
}
struct ReppyHeading: View {
    var text: String
    var body: some View { Text(text).reppyTypography(.heading).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader) }
}
struct ReppyText: View {
    var text: String
    var tone: TextTone = .normal
    var body: some View { Text(text).reppyTypography(.body).foregroundStyle(tone.color).fixedSize(horizontal: false, vertical: true) }
}
struct ReppyCaption: View {
    var text: String
    var body: some View { Text(text).reppyTypography(.caption).foregroundStyle(ReppyTheme.secondary).fixedSize(horizontal: false, vertical: true) }
}
struct ReppyNumber: View {
    var value: String
    var body: some View { Text(value).reppyTypography(.number).monospacedDigit() }
}
extension EnvironmentValues {
    @Entry var authControls = false
}

enum ActionKind { case primary, secondary, danger }
struct ReppyButtonStyle: ButtonStyle {
    var kind: ActionKind = .secondary
    var compact = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.authControls) private var auth
    func makeBody(configuration: Configuration) -> some View {
        let subdued = auth && !enabled
        let primary = kind == .primary
        configuration.label.reppyTypography(.button).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).padding(.horizontal, ReppyMetrics.controlPadding).padding(.vertical, ReppyMetrics.space8)
            .frame(minHeight: compact ? ReppyMetrics.compact : auth ? ReppyMetrics.fieldHeight : ReppyMetrics.control)
            .foregroundStyle(subdued ? ReppyTheme.secondary : primary ? ReppyTheme.selectedText : kind == .danger ? ReppyTheme.error : ReppyTheme.text)
            .background(primary ? (subdued ? ReppyTheme.lime.opacity(0.20) : ReppyTheme.lime) : ReppyTheme.button, in: RoundedRectangle(cornerRadius: ReppyMetrics.radius))
            .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : auth ? 1 : 0.4)
    }
}
struct ReppyButton: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var title: String
    var icon: String? = nil
    var kind: ActionKind = .secondary
    var compact = false
    var disabled = false
    var action: () -> Void
    var body: some View {
        Button(action: action) { if let icon, !typeSize.isAccessibilitySize { Label(title, systemImage: icon) } else { Text(title) } }
            .buttonStyle(ReppyButtonStyle(kind: kind, compact: compact)).disabled(disabled).listRowSeparator(.hidden)
    }
}
struct ReppyLink<Destination: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var title: String
    var subtitle: String? = nil
    var icon: String = "chevron.right"
    var kind: ActionKind = .secondary
    @ViewBuilder var destination: () -> Destination
    var body: some View {
        NavigationLink(destination: destination) {
            HStack(spacing: 12) {
                if subtitle == nil {
                    Spacer(minLength: 0)
                    Group {
                        if typeSize.isAccessibilitySize { Text(title) }
                        else { Label(title, systemImage: icon) }
                    }.font(.body.weight(.semibold)).multilineTextAlignment(.center)
                    Spacer(minLength: 0)
                } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text(title).font(.body.weight(.semibold)).multilineTextAlignment(.leading)
                    if let subtitle { Text(subtitle).font(.subheadline).foregroundStyle(ReppyTheme.secondary).multilineTextAlignment(.leading) }
                }.frame(maxWidth: .infinity, alignment: .leading)
                if !typeSize.isAccessibilitySize { Image(systemName: icon).accessibilityHidden(true) }
                }
            }.padding(.horizontal, ReppyMetrics.controlPadding).padding(.vertical, ReppyMetrics.space8).frame(maxWidth: .infinity, minHeight: ReppyMetrics.control)
                .foregroundStyle(kind == .primary ? ReppyTheme.selectedText : ReppyTheme.text)
                .background(kind == .primary ? ReppyTheme.lime : ReppyTheme.button, in: RoundedRectangle(cornerRadius: ReppyMetrics.radius))
        }.buttonStyle(.plain)
    }
}
struct ReppyField: View {
    @Environment(\.authControls) private var auth
    var title: String
    @Binding var text: String
    var multiline = false
    var keyboard: UIKeyboardType = .default
    var error: String? = nil
    var placeholder: String? = nil
    var characterLimit: Int? = nil
    var oneTimeCode = false
    private var limitedText: Binding<String> {
        Binding(get: { text }, set: { value in
            // Keep existing long values editable without truncating them on open.
            guard let limit = characterLimit, value.utf16.count > limit,
                  value.utf16.count >= text.utf16.count else { text = value; return }
            if text.utf16.count <= limit {
                var remaining = limit
                text = String(value.prefix { character in
                    remaining -= character.utf16.count
                    return remaining >= 0
                })
            }
        })
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.subheadline).foregroundStyle(ReppyTheme.secondary)
            if multiline {
                TextField("", text: limitedText, prompt: placeholder.map { Text($0).foregroundStyle(ReppyTheme.placeholder) }, axis: .vertical).lineLimit(1...8).reppyField(invalid: error != nil).keyboardType(keyboard).accessibilityLabel(title).accessibilityHint(error ?? "")
            } else if oneTimeCode {
                TextField("", text: limitedText)
                    .font(.title2.monospacedDigit().weight(.semibold))
                    .tracking(ReppyMetrics.space4).multilineTextAlignment(.center)
                    .keyboardType(.numberPad).textContentType(.oneTimeCode)
                    .reppyField(invalid: error != nil).accessibilityLabel(title).accessibilityHint(error ?? "")
            } else { TextField("", text: limitedText, prompt: placeholder.map { Text($0).foregroundStyle(ReppyTheme.placeholder) }).reppyField(invalid: error != nil).keyboardType(keyboard).accessibilityLabel(title).accessibilityHint(error ?? "") }
            if let characterLimit, !auth || text.utf16.count >= characterLimit - 10 {
                ReppyCaption(text: "\(text.utf16.count)/\(characterLimit)").frame(maxWidth: .infinity, alignment: .trailing)
            }
            if let error { ReppyText(text: error, tone: .error) }
        }
    }
}
private struct FieldModifier: ViewModifier {
    @Environment(\.authControls) private var auth
    var invalid = false
    var compact = false
    @FocusState private var focused: Bool
    @Environment(\.isEnabled) private var enabled
    func body(content: Content) -> some View {
        let border = auth ? ReppyTheme.muted : ReppyTheme.outline
        let focus = auth ? ReppyTheme.limeStrong : ReppyTheme.lime
        content.reppyTypography(.body).focused($focused)
            .padding(.horizontal, compact ? ReppyMetrics.space6 : auth ? ReppyMetrics.controlPadding : ReppyMetrics.space8)
            .padding(.vertical, ReppyMetrics.space4)
            .frame(minHeight: auth ? ReppyMetrics.fieldHeight : ReppyMetrics.small)
            .background(ReppyTheme.field, in: RoundedRectangle(cornerRadius: ReppyMetrics.radius))
            .overlay(RoundedRectangle(cornerRadius: ReppyMetrics.radius).stroke(invalid ? ReppyTheme.error : focused ? focus : border, lineWidth: focused || (auth && invalid) ? ReppyMetrics.focusWidth : 1))
            .opacity(enabled || auth ? 1 : 0.4)
    }
}
private extension View { func reppyField(invalid: Bool = false, compact: Bool = false) -> some View { modifier(FieldModifier(invalid: invalid, compact: compact)) } }
// An unanchored scroll only moves an obscured target, by the shortest distance.
// Include breathing room in its scroll bounds without changing the set grid.
extension EnvironmentValues {
    @Entry var centerWorkoutField: (UUID) -> Void = { _ in }
    @Entry var revealWorkoutTarget: (UUID) -> Void = { _ in }
}

extension View {
    func workoutScrolling(initialExercise: String? = nil) -> some View {
        ScrollViewReader { proxy in
            self.environment(\.revealWorkoutTarget, { proxy.scrollTo($0) })
                .environment(\.centerWorkoutField, { proxy.scrollTo($0, anchor: .center) })
                .onAppear { if let initialExercise { proxy.scrollTo(initialExercise, anchor: .top) } }
        }
    }

    func workoutScrollTarget(_ id: UUID) -> some View {
        padding(.vertical, ReppyMetrics.space12).id(id).padding(.vertical, -ReppyMetrics.space12)
    }
}

struct ReppyNumericField: View {
    @Environment(\.revealWorkoutTarget) private var reveal
    @Environment(\.centerWorkoutField) private var centerField
    @State private var scrollID = UUID()
    var title: String
    @Binding var value: Double
    var integer = false
    var exerciseName: String? = nil
    @State private var text = ""
    @FocusState private var focused: Bool
    @ScaledMetric(relativeTo: .body) private var size = ReppyMetrics.setNumberFont
    private func parse(_ input: String) -> Double? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return 0 }
        let pattern = integer ? #"^[0-9]+$"# : #"^[0-9]*(?:[.,][0-9]*)?$"#
        guard trimmed.range(of: pattern, options: .regularExpression) != nil,
              let number = ReppyValidation.number(trimmed), !integer || number <= Double(Int32.max) else { return nil }
        return number
    }
    var body: some View {
        // Only edits from the keyboard should write through to the session.
        TextField(title, text: Binding(get: { text }, set: { input in
            text = input
            if let parsed = parse(input), parsed != value { value = parsed }
        }), prompt: Text("0").foregroundStyle(ReppyTheme.placeholder))
            .font(.system(size: size, weight: .medium)).monospacedDigit().multilineTextAlignment(.center)
            .keyboardType(integer ? .numberPad : .decimalPad).focused($focused)
            .accessibilityIdentifier(title)
            .accessibilityLabel(exerciseName.map { title + ", " + $0 } ?? title)
            .accessibilityHint(parse(text) == nil ? "Проверь число." : integer ? "Введи целое число." : "Можно вводить дробное число с запятой.")
            .padding(.horizontal, ReppyMetrics.space6).frame(minWidth: ReppyMetrics.small, minHeight: ReppyMetrics.small)
            .background {
                RoundedRectangle(cornerRadius: ReppyMetrics.radius).fill(ReppyTheme.field)
                    .contentShape(Rectangle()).onTapGesture { focused = true }
            }
            .overlay(RoundedRectangle(cornerRadius: ReppyMetrics.radius).stroke(parse(text) == nil ? ReppyTheme.error : focused ? ReppyTheme.lime : ReppyTheme.outline, lineWidth: focused ? ReppyMetrics.focusWidth : 1))
            .workoutScrollTarget(scrollID)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                guard focused else { return }
                Task { @MainActor in
                    await Task.yield()
                    if focused { centerField(scrollID) }
                }
            }
            .onAppear { if text.isEmpty { text = value.reppyNumber } }
            .onChange(of: focused) { _, active in
                if active {
                    Task { @MainActor in
                        await Task.yield()
                        guard focused else { return }
                        reveal(scrollID)
                        UIApplication.shared.sendAction(#selector(UIResponder.selectAll(_:)), to: nil, from: nil, for: nil)
                    }
                } else { text = value.reppyNumber }
            }
            .onChange(of: value) { _, value in
                // Keep local formatting while typing, but always display a new
                // server value, including when this field still has focus.
                if value >= 0, parse(text) != value { text = value.reppyNumber }
            }
    }
}
struct ReppyDateField: View {
    var title: String
    @Binding var date: Date
    var time = false
    var compact = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var presented = false
    @State private var pendingDate = Date()
    var body: some View {
        if typeSize.isAccessibilitySize {
            ReppyStack(compact: true) {
                ReppyCaption(text: title)
                Button {
                    pendingDate = date; presented = true
                } label: {
                    Text(time ? date.formatted(.dateTime.hour().minute().locale(Locale(identifier: "ru_RU"))) : date.formatted(.dateTime.day().month(.wide).year().locale(Locale(identifier: "ru_RU"))))
                }.buttonStyle(.plain).reppyField(compact: compact).accessibilityLabel(title).accessibilityValue(date.formatted(date: time ? .omitted : .long, time: time ? .shortened : .omitted))
            }.sheet(isPresented: $presented) {
                NavigationStack {
                    DatePicker(title, selection: $pendingDate, displayedComponents: time ? [.hourAndMinute] : [.date])
                        .datePickerStyle(.wheel).labelsHidden()
                        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) { Button("Отмена") { presented = false } }
                            ToolbarItem(placement: .confirmationAction) { Button("Готово") { date = pendingDate; presented = false } }
                        }
                }.presentationDetents([.medium, .large]).presentationCornerRadius(ReppyMetrics.modalRadius)
            }
        } else {
        DatePicker(title, selection: $date, displayedComponents: time ? [.hourAndMinute] : [.date])
            .datePickerStyle(.compact).reppyField(compact: compact).tint(ReppyTheme.text)
        }
    }
}
struct ReppyPicker<T: Hashable, Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var title: String
    @Binding var selection: T
    var compact = false
    var selectedTitle: String? = nil
    @ViewBuilder var content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: ReppyMetrics.space8) {
            Text(title).font(.subheadline).foregroundStyle(ReppyTheme.secondary)
            if typeSize.isAccessibilitySize, let selectedTitle {
                // The native menu picker clips a wrapped label to one line on
                // iOS 26. Let SwiftUI measure the label and keep native options.
                Menu {
                    Picker(title, selection: $selection, content: content).pickerStyle(.inline).labelsHidden()
                } label: {
                    HStack {
                        Text(selectedTitle).fixedSize(horizontal: false, vertical: true)
                            .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.up.chevron.down").font(.caption)
                    }.foregroundStyle(ReppyTheme.text).reppyField(compact: compact)
                }
                .accessibilityLabel(title).accessibilityValue(selectedTitle).accessibilityIdentifier(title)
            } else {
                Picker(title, selection: $selection, content: content).pickerStyle(.menu).labelsHidden()
                    .frame(maxWidth: .infinity, alignment: .leading).reppyField(compact: compact).tint(ReppyTheme.text)
                    .accessibilityLabel(title).accessibilityIdentifier(title)
            }
        }
    }
}
struct ReppyMultiplePicker: View {
    var title: String
    var options: [String]
    @Binding var selection: Set<String>
    var error: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: ReppyMetrics.space8) {
            ReppyCaption(text: title)
            Menu {
                ForEach(options, id: \.self) { option in
                    Toggle(option, isOn: Binding(
                        get: { selection.contains(option) },
                        set: { selected in
                            if selected { selection.insert(option) }
                            else { selection.remove(option) }
                        }
                    ))
                }
            } label: {
                HStack {
                    Text(selection.isEmpty ? "Выбрать" : options.filter(selection.contains).joined(separator: ", "))
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.up.chevron.down").font(.caption)
                }.foregroundStyle(ReppyTheme.text).reppyField(invalid: error != nil)
            }
            .menuActionDismissBehavior(.disabled)
            .accessibilityLabel(title)
            .accessibilityIdentifier(title)
            .accessibilityHint(error ?? "")
            if let error { ReppyText(text: error, tone: .error) }
        }
    }
}
struct ReppyToggle: View {
    var title: String
    @Binding var value: Bool
    var body: some View { Toggle(title, isOn: $value).tint(ReppyTheme.lime).frame(minHeight: ReppyMetrics.compact) }
}
struct ReppyEmpty: View {
    var title: String
    var message: String
    var icon = "dumbbell"
    var body: some View {
        VStack(spacing: ReppyMetrics.space16) {
            Image(systemName: icon)
                .font(.system(size: ReppyMetrics.emptyIcon))
                .foregroundStyle(ReppyTheme.limeStrong)
                .accessibilityHidden(true)
            ReppyHeading(text: title)
            ReppyCaption(text: message)
        }
        .multilineTextAlignment(.center)
        .padding(ReppyMetrics.emptyInset)
        .frame(maxWidth: .infinity, minHeight: ReppyMetrics.emptyMinHeight, alignment: .center)
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
}
struct ReppyStatus: View {
    var message: String
    var error = false
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(message, systemImage: error ? "exclamationmark.triangle" : "info.circle").font(.body).foregroundStyle(error ? ReppyTheme.error : ReppyTheme.secondary)
            if let actionTitle, let action { ReppyButton(title: actionTitle, compact: true, action: action) }
        }.padding(ReppyMetrics.space16).frame(maxWidth: .infinity, alignment: .leading).background(ReppyTheme.surface, in: RoundedRectangle(cornerRadius: ReppyMetrics.cardRadius))
            .accessibilityElement(children: .contain)
    }
}
struct ReppyLoading: View {
    var body: some View { ZStack { Color.black.ignoresSafeArea(); ProgressView("REPPY").tint(.white).foregroundStyle(.white) } }
}
struct ReppyBrand: View {
    var body: some View { Image("Wordmark").resizable().scaledToFit().frame(width: 150, height: 44).accessibilityLabel("REPPY") }
}
struct ReppyHeaderBrand: View {
    var body: some View {
        Image("Wordmark").resizable().scaledToFit().frame(width: 100, height: ReppyMetrics.small).accessibilityLabel("REPPY")
    }
}
struct ReppyToolbarIcon: View {
    var icon: String
    var selected = false
    var primary = false
    var body: some View {
        Image(systemName: icon).font(.system(size: ReppyMetrics.iconSize, weight: .medium))
            .foregroundStyle(primary ? ReppyTheme.selectedText : selected ? ReppyTheme.lime : ReppyTheme.text)
            .frame(width: ReppyMetrics.small, height: ReppyMetrics.small)
            .background(primary ? ReppyTheme.lime : ReppyTheme.button, in: RoundedRectangle(cornerRadius: ReppyMetrics.radius))
    }
}

// Native scroll/keyboard behavior; the auth screen has no marketing sections.
struct ReppyKeyboardToolbar: ToolbarContent {
    var body: some ToolbarContent {
        ToolbarItemGroup(placement: .keyboard) {
            Spacer()
            Button("Скрыть клавиатуру", systemImage: "keyboard.chevron.compact.down") {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }.accessibilityIdentifier("dismiss-keyboard")
        }
    }
}

struct ReppyAuthPage<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(alignment: .leading, spacing: ReppyMetrics.cardGap, content: content)
                    .frame(maxWidth: 440, alignment: .leading)
                    .padding(ReppyMetrics.pageInset)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: geometry.size.height, alignment: .center)
            }.onAppear { ActivityLog.record("screen.signin") }.scrollDismissesKeyboard(.interactively)
        }.background(ReppyTheme.background.ignoresSafeArea())
        .environment(\.authControls, true)
        .toolbar { ReppyKeyboardToolbar() }
    }
}

struct ReppyAuthIntro: View {
    var title = "Вход"
    var eyebrow: String? = nil
    var showBrand = true
    var body: some View {
        ReppyStack {
            if showBrand { ReppyBrand() }
            ReppyStack(compact: true) {
                if let eyebrow { ReppyCaption(text: eyebrow) }
                Text(title).font(.title2.bold()).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
        }
    }
}
struct ReppySearch: View {
    @Binding var text: String
    var body: some View { TextField("Поиск", text: $text, prompt: Text("Поиск").foregroundStyle(ReppyTheme.placeholder)).textInputAutocapitalization(.never).autocorrectionDisabled().reppyField().accessibilityLabel("Поиск") }
}
struct ReppyProgressBar: View {
    var completed: Int
    var total: Int
    var body: some View { ProgressView(value: Double(completed), total: Double(max(total, 1))).tint(ReppyTheme.lime).accessibilityLabel("Выполнено \(completed) из \(total) подходов") }
}
extension Double {
    var reppyNumber: String {
        guard isFinite else { return "" }
        return formatted(.number.locale(Locale(identifier: "ru_RU")).precision(.fractionLength(0...2)).grouping(.never))
    }
}

// All explicit-save editors share navigation actions and the same draft exit policy.
struct ReppyFormActions: ViewModifier {
    var saveTitle: String
    var saveLabel: String? = nil
    var cancelTitle = "Отмена"
    var cancelIcon = true
    var showsCancel = true
    var showsSave = true
    var disabled = false
    var busy = false
    var hasChanges = true
    var allowsKeepDraft = true
    var save: () -> Void
    var discard: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var confirmExit = false
    func body(content: Content) -> some View {
        content.navigationBarBackButtonHidden()
            .interactiveDismissDisabled(busy || hasChanges)
            .toolbar {
                if showsCancel {
                    ToolbarItem(placement: .cancellationAction) {
                        Button { if hasChanges { confirmExit = true } else { dismiss() } } label: {
                            if cancelIcon { Image(systemName: "chevron.left") }
                            else { Text(cancelTitle) }
                        }.accessibilityLabel(cancelIcon ? "Назад" : cancelTitle)
                            .modifier(ReppySecondaryToolbarStyle()).disabled(busy).accessibilityIdentifier("form-cancel")
                    }
                }
                if showsSave {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(action: save) { Text(saveTitle).foregroundStyle(disabled || busy ? ReppyTheme.secondary : ReppyTheme.selectedText) }
                            .accessibilityLabel(saveLabel ?? saveTitle).buttonStyle(.borderedProminent)
                            .tint(disabled || busy ? ReppyTheme.button : ReppyTheme.lime).disabled(disabled || busy)
                    }
                }
            }
            .alert("Выйти из редактора?", isPresented: $confirmExit) {
                if allowsKeepDraft { Button("Сохранить черновик и выйти") { dismiss() } }
                Button("Удалить изменения", role: .destructive, action: discard)
                Button("Продолжить редактирование", role: .cancel) {}
            } message: { Text(allowsKeepDraft ? "Черновик хранится на этом iPhone. Сохранённые данные изменятся только после сохранения формы." : "При выходе изменения не сохранятся.") }
    }
}
extension View {
    func reppyFormActions(saveTitle: String = "Сохранить", saveLabel: String? = nil, cancelTitle: String = "Отмена", cancelIcon: Bool = true, showsCancel: Bool = true, showsSave: Bool = true, disabled: Bool = false, busy: Bool = false, hasChanges: Bool = true, allowsKeepDraft: Bool = true, save: @escaping () -> Void, discard: @escaping () -> Void) -> some View {
        modifier(ReppyFormActions(saveTitle: saveTitle, saveLabel: saveLabel, cancelTitle: cancelTitle, cancelIcon: cancelIcon, showsCancel: showsCancel, showsSave: showsSave, disabled: disabled, busy: busy, hasChanges: hasChanges, allowsKeepDraft: allowsKeepDraft, save: save, discard: discard))
    }
}
struct ReppyInvitationInput: View {
    @Binding var text: String
    var body: some View {
        ReppyStack {
            ReppyField(title: "Приглашение", text: $text, keyboard: .URL)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            PasteButton(payloadType: String.self) { values in
                if let value = values.first { text = value.trimmingCharacters(in: .whitespacesAndNewlines) }
            }.buttonStyle(.bordered).accessibilityLabel("Вставить приглашение")
        }
    }
}

// Read-only sheets and pickers always expose a reachable native close action.
struct ReppySecondaryToolbarStyle: ViewModifier {
    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 26.0, *) { content.buttonStyle(.automatic) }
        else { content.buttonStyle(.bordered) }
    }
}
struct ReppyDismissAction: ViewModifier {
    var title = "Закрыть"
    var disabled = false
    @Environment(\.dismiss) private var dismiss
    func body(content: Content) -> some View {
        content.toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(title) { dismiss() }.modifier(ReppySecondaryToolbarStyle()).disabled(disabled)
            }
        }
    }
}
extension View {
    func reppyDismissAction(title: String = "Закрыть", disabled: Bool = false) -> some View { modifier(ReppyDismissAction(title: title, disabled: disabled)) }
}

struct ReppyActionGroup<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @ViewBuilder var content: () -> Content
    var body: some View {
        if typeSize.isAccessibilitySize {
            VStack(spacing: ReppyMetrics.space12, content: content)
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: ReppyMetrics.space12, content: content).fixedSize(horizontal: true, vertical: false)
                VStack(spacing: ReppyMetrics.space12, content: content)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct ReppyWorkoutSuccessArt: View {
    var body: some View {
        Image("WorkoutSuccess").resizable().scaledToFit()
            .frame(height: (ReppyMetrics.space16 * 2) * 4).frame(maxWidth: .infinity)
            .accessibilityLabel("Динозавр показывает большой палец")
    }
}
