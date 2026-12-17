import SwiftUI

private let reppyMuscles = ["Грудь", "Спина", "Плечи", "Бицепс", "Трицепс", "Квадрицепс", "Ягодицы", "Задняя поверхность бедра", "Икры", "Кор"]
private extension ExerciseDefinition {
    func matchesSearch(_ search: String) -> Bool {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let groups = muscle_groups.isEmpty ? [primary_muscle] : muscle_groups
        return query.isEmpty || ([name] + groups + [equipment]).joined(separator: " ")
            .range(of: query, options: .caseInsensitive, locale: Locale(identifier: "ru_RU")) != nil
    }
    static func ordered(_ first: Self, _ second: Self) -> Bool {
        let order = first.name.compare(second.name, locale: Locale(identifier: "ru_RU"))
        return order == .orderedSame ? first.id < second.id : order == .orderedAscending
    }

    var metadata: String {
        exerciseMetadata(groups: muscle_groups.isEmpty ? [primary_muscle] : muscle_groups, equipment: equipment,
                         isCustom: owner_id != nil, loadMode: load_mode, measureType: measure_type)
    }
}

struct ExercisePickerScreen: View {
    @EnvironmentObject private var store: AppStore
    var onChoose: ((ExerciseDefinition) -> Void)?
    var exercises: Binding<[WorkoutExercise]>?
    var keepLastExercise = false
    @State private var search = ""
    @State private var muscle = "Все"
    @State private var createDefinition = false
    init(onChoose: @escaping (ExerciseDefinition) -> Void) { self.onChoose = onChoose; exercises = nil }
    init(exercises: Binding<[WorkoutExercise]>, keepLastExercise: Bool = false) { self.exercises = exercises; self.keepLastExercise = keepLastExercise; onChoose = nil }
    private func add(_ definition: ExerciseDefinition) {
        if let exercises { exercises.wrappedValue.append(WorkoutExercise(definition: definition)) }
        else { onChoose?(definition) }
    }
    var body: some View {
        ReppyPage(back: true, nativeList: true, compactList: true, title: exercises == nil ? "Упражнение" : "Добавить упражнения") {
            ReppyPicker(title: "Мышечная группа", selection: $muscle) { Text("Все").tag("Все"); ForEach(reppyMuscles, id: \.self) { Text($0).tag($0) } }
            if let exercises { ReppyCaption(text: "В тренировке: \(exercises.wrappedValue.count)") }
            if store.isTrainer {
                ReppyButton(title: "Создать своё упражнение", icon: "plus") { createDefinition = true }
            }
            let definitions = store.data.selectableDefinitions.filter { definition in
                definition.matchesSearch(search) && (muscle == "Все" || definition.muscle_groups.contains(muscle) || definition.primary_muscle == muscle)
            }.sorted(by: ExerciseDefinition.ordered)
            if definitions.isEmpty { ReppyEmpty(title: "Ничего не найдено", message: "Измени поиск или выбери другую мышечную группу.") }
            ForEach(definitions) { definition in
                if store.isTrainer, let owner = definition.owner_id, owner == store.profile?.id {
                    ReppyLink(title: "Изменить «\(definition.name)»", icon: "pencil") { DefinitionFormScreen(original: definition) }
                }
                if let exercises {
                    ReppyExerciseQuantityRow(name: definition.name, subtitle: definition.metadata,
                        count: exercises.wrappedValue.filter { $0.exerciseId == definition.id }.count,
                        canRemove: !keepLastExercise || exercises.wrappedValue.count > 1,
                        onRemove: {
                            guard !keepLastExercise || exercises.wrappedValue.count > 1 else { return }
                            if let index = exercises.wrappedValue.lastIndex(where: { $0.exerciseId == definition.id }) { exercises.wrappedValue.remove(at: index) }
                        }, onAdd: { add(definition) }).disabled(store.busy)
                } else { ReppyChoiceRow(title: definition.name, subtitle: definition.metadata) { add(definition) }.disabled(store.busy) }
            }
        }.reppyDismissAction(title: exercises == nil ? "Закрыть" : "Готово")
            .navigationDestination(isPresented: $createDefinition) { DefinitionFormScreen(seedName: search, seedMuscle: muscle, onSaved: add) }
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Поиск")
    }
}
struct ExerciseLibraryScreen: View {
    @State private var muscle = "Все"
    @EnvironmentObject private var store: AppStore
    @State private var search = ""
    var body: some View {
        ReppyPage(back: true, title: "Библиотека упражнений") {
            ReppySearch(text: $search)
            ReppyPicker(title: "Мышечная группа", selection: $muscle) { Text("Все").tag("Все"); ForEach(reppyMuscles, id: \.self) { Text($0).tag($0) } }
            ReppyLink(title: "Создать упражнение", icon: "plus") { DefinitionFormScreen(seedName: search, seedMuscle: muscle) }
            let definitions = store.data.selectableDefinitions.filter { $0.matchesSearch(search) && (muscle == "Все" || $0.muscle_groups.contains(muscle) || $0.primary_muscle == muscle) }.sorted(by: ExerciseDefinition.ordered)
            if definitions.isEmpty {
                ReppyEmpty(title: search.isEmpty ? "Библиотека пока пуста" : "Ничего не найдено", message: search.isEmpty ? "Создай первое упражнение, чтобы использовать его в тренировках." : "Измени название в поиске или создай своё упражнение.")
            }
            ForEach(definitions) { definition in
                ReppyCard {
                    ReppyHeading(text: definition.name)
                    ReppyCaption(text: definition.metadata)
                    if definition.owner_id == store.profile?.id { ReppyLink(title: "Изменить", icon: "pencil") { DefinitionFormScreen(original: definition) } }
                }
            }
        }
    }
}
private struct DefinitionDraft: Codable, Equatable {
    var id: String; var name: String; var equipment: String; var groups: Set<String>; var loadMode: LoadMode; var measureType: MeasureType
}
struct DefinitionFormScreen: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var original: ExerciseDefinition? = nil
    var seedName = ""
    var seedMuscle = "Все"
    var onSaved: ((ExerciseDefinition) -> Void)? = nil
    @State private var id = UUID().uuidString.lowercased()
    @State private var name = ""
    @State private var equipment = ""
    @State private var groups: Set<String> = []
    @State private var loadMode = LoadMode.external
    @State private var measureType = MeasureType.reps
    @State private var initialized = false
    @State private var initialDraft: DefinitionDraft?
    @State private var lastValue: DefinitionDraft?
    @State private var pendingDraft: DefinitionDraft?
    @State private var choosingDraft = false
    @State private var touchedName = false
    @State private var touchedGroups = false
    private var formValue: DefinitionDraft { DefinitionDraft(id: id, name: name, equipment: equipment, groups: groups, loadMode: loadMode, measureType: measureType) }
    private var definition: ExerciseDefinition {
        let ordered = reppyMuscles.filter { groups.contains($0) }
        let trimmedEquipment = equipment.trimmingCharacters(in: .whitespacesAndNewlines)
        return ExerciseDefinition(id: original?.id ?? id, slug: nil, owner_id: store.profile?.id, name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            primary_muscle: ordered.first ?? "Другое", muscle_groups: ordered,
            equipment: trimmedEquipment.isEmpty ? (loadMode == .bodyweight ? "Свой вес" : "Другое") : trimmedEquipment,
            measure_type: measureType, load_mode: loadMode, archived_at: nil)
    }
    private var draftKey: String { "definition:\(original?.id ?? "new")" }
    var body: some View {
        let errors = ReppyValidation.definitionErrors(definition, definitions: store.data.selectableDefinitions)
        let nameError = touchedName || !name.isEmpty ? errors.first { $0.field == .name }?.message : nil
        let equipmentError = errors.first { $0.field == .equipment }?.message
        let groupsError = touchedGroups || (touchedName && !name.isEmpty) ? errors.first { $0.field == .muscles }?.message : nil
        ScrollViewReader { scroll in
            ReppyPage(back: true, title: "Упражнение") {
                ReppyCaption(text: original == nil ? "Своё упражнение" : "Изменить упражнение")
                ReppyCard {
                    ReppyField(title: "Название", text: Binding(get: { name }, set: { name = $0; touchedName = true }), error: nameError, placeholder: "Например: тяга полотенца")
                    if nameError == nil { ReppyCaption(text: "От 2 до 160 символов") }
                    ReppyField(title: "Оборудование", text: $equipment, error: equipmentError, placeholder: "Например: гантели")
                        .id("definition-equipment")
                    ReppyExerciseModes(loadMode: $loadMode, measureType: $measureType, compact: false)
                    ReppyMultiplePicker(title: "Мышечные группы", options: reppyMuscles,
                        selection: Binding(get: { groups }, set: { groups = $0; touchedGroups = true }), error: groupsError)
                }
            }
            .onChange(of: equipmentError) { _, error in
                if error != nil { revealEquipmentError(scroll) }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                if equipmentError != nil { revealEquipmentError(scroll) }
            }
        }.reppyFormActions(saveTitle: onSaved == nil ? "Сохранить" : "Сохранить и добавить", disabled: !errors.isEmpty || pendingDraft != nil, busy: store.busy, hasChanges: initialDraft != nil && initialDraft != formValue, save: {
                let definition = self.definition
                Task { if await store.run({
                    try await store.saveDefinition(definition, isNew: original == nil)
                    try DraftStorage.remove(account: store.accountKey, key: draftKey)
                }) { onSaved?(definition); dismiss() } }
            }, discard: {
                do { try DraftStorage.remove(account: store.accountKey, key: draftKey); dismiss() } catch { store.present(error) }
            })
            .onAppear(perform: initialize)
            .onChange(of: formValue) { _, value in
                guard initialized, pendingDraft == nil, value != lastValue else { return }
                saveDraft()
            }
            .alert("Есть несохранённое упражнение", isPresented: $choosingDraft, presenting: pendingDraft) { draft in
                Button("Продолжить черновик") { restore(draft); pendingDraft = nil }
                Button("Начать с поиска", role: .destructive) { pendingDraft = nil; saveDraft() }
                Button("Отмена", role: .cancel) { dismiss() }
            } message: { draft in
                Text("Черновик — " + summary(draft) + ". Поиск — " + summary(formValue) + ". Если начнёшь с поиска, этот черновик будет заменён.")
            }
    }

    private func revealEquipmentError(_ scroll: ScrollViewProxy) {
        Task { @MainActor in
            await Task.yield()
            scroll.scrollTo("definition-equipment", anchor: .top)
        }
    }

    private func summary(_ value: DefinitionDraft) -> String {
        ([value.name.isEmpty ? "Без названия" : value.name] + value.groups.sorted()).joined(separator: " · ")
    }

    private func initialize() {
        guard !initialized else { return }
        initialized = true
        if let original {
            id = original.id; name = original.name; equipment = original.equipment
            groups = Set(original.muscle_groups); loadMode = original.load_mode; measureType = original.measure_type
        } else {
            name = seedName.trimmingCharacters(in: .whitespacesAndNewlines)
            if reppyMuscles.contains(seedMuscle) { groups = [seedMuscle] }
        }
        initialDraft = formValue
        lastValue = formValue
        guard let draft: DefinitionDraft = store.restoreDraft(key: draftKey) else { return }
        if original == nil && ((!name.isEmpty && name != draft.name) || !groups.isSubset(of: draft.groups)) {
            pendingDraft = draft
            choosingDraft = true
        } else { restore(draft) }
    }

    private func restore(_ draft: DefinitionDraft) {
        lastValue = draft
        id = draft.id; name = draft.name; equipment = draft.equipment
        groups = draft.groups; loadMode = draft.loadMode; measureType = draft.measureType
    }

    private func saveDraft() {
        do { try DraftStorage.save(formValue, account: store.accountKey, key: draftKey); lastValue = formValue }
        catch { store.present(error) }
    }
}
