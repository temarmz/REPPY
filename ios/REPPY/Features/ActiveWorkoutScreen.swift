import SwiftUI

struct SessionDraft: Codable {
    var session: WorkoutSession
    var workout: Workout
    var results: [SetResult]

    func matches(_ remote: WorkoutSession, results stored: [SetResult]) -> Bool {
        session.id == remote.id && workout == remote.workout_snapshot &&
            results.sorted { $0.id < $1.id } == stored.sorted { $0.id < $1.id }
    }
}
struct ActiveWorkoutScreen: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var sessionID: String
    var editingHistory = false
    var onCompleted: (() -> Void)? = nil
    @State private var draft: SessionDraft?
    @State private var baseResults: [SetResult] = []
    @State private var revision = 0
    @State private var savedRevision = 0
    @State private var saving = false
    @State private var restoringRemote = false
    @State private var status: ReppyWorkoutSaveStatus = .saved
    @State private var debounce: Task<Void, Never>?
    @State private var finish = false
    @State private var structure = false
    @State private var selectedExerciseID: String?
    @State private var reorder = false
    @State private var picker = false
    @State private var charge = true
    @State private var feedbackMood = ""
    @State private var feedbackComment = ""
    @State private var completed = false
    @State private var didFinish = false
    @State private var instruction: WorkoutExercise?
    @State private var confirmReload = false
    @State private var discardCorrection = false
    @State private var draftAccount = ""
    private var draftKey: String { "\(editingHistory ? "correction" : "active"):\(sessionID)" }
    @ViewBuilder var body: some View {
        if completed && !editingHistory { SessionResultScreen(sessionID: sessionID, showsSuccessArt: didFinish) }
        else { activeContent }
    }
    private var activeContent: some View {
        ReppyPage(back: true, onConflictReload: { confirmReload = true }) {
            if let value = draft {
                if let assignment = store.data.assignments.first(where: { $0.id == value.session.assignment_id }) { ReppyCaption(text: "\(store.data.student(for: assignment)?.name ?? "Ученик") · \(assignment.scheduleLabel)") }
                if editingHistory { ReppyField(title: "Название тренировки", text: Binding(get: { draft?.workout.name ?? "" }, set: { draft?.workout.name = $0 })) }
                else { ReppyTitle(text: value.workout.name) }
                if store.conflict || status == .outdatedDraft {
                    ReppyButton(title: "Загрузить актуальную тренировку", icon: "arrow.clockwise", disabled: saving || store.busy) { confirmReload = true }
                }
                if editingHistory, let completedAt = value.session.completed_at.flatMap(ReppyDate.parse) {
                    ReppyWorkoutOverview(elapsed: elapsed(from: value.session.started_at, now: completedAt), status: status)
                } else {
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        ReppyWorkoutOverview(elapsed: elapsed(from: value.session.started_at, now: context.date), status: status)
                    }
                }
                ReppyHeading(text: "Упражнения")
                ForEach(Array(value.workout.exercises.enumerated()), id: \.element.id) { index, exercise in
                    ReppyActiveExerciseCard(exercise: exercise, results: Binding(get: { draft?.results ?? [] }, set: { draft?.results = $0 }), number: index + 1, editingHistory: editingHistory,
                        onInstruction: { instruction = exercise },
                        onAddSet: { addSet(to: exercise.id) },
                        onRemoveSet: { removeLastSet(from: exercise.id, setID: exercise.plannedSets.last?.id) },
                        canRemoveSet: exercise.plannedSets.count > 0,
                        onMoveUp: { moveExercise(exercise.id, by: -1) }, onMoveDown: { moveExercise(exercise.id, by: 1) }, onEditPlan: { selectedExerciseID = exercise.id; structure = true },
                        canMoveUp: index > 0, canMoveDown: index + 1 < value.workout.exercises.count,
                        onDelete: { if (draft?.workout.exercises.count ?? 0) > 1 { draft?.workout.exercises.removeAll { $0.id == exercise.id } } },
                        canDelete: value.workout.exercises.count > 1,
                        onNoteChange: { note in
                            if let position = draft?.workout.exercises.firstIndex(where: { $0.id == exercise.id }) { draft?.workout.exercises[position].coachNote = note }
                        })
                }
                ReppyButton(title: editingHistory ? "Сохранить исправления" : "Завершить тренировку", icon: "checkmark", kind: .primary, disabled: saving || store.busy) {
                    if status == .outdatedDraft || store.conflict { confirmReload = true; return }
                    if editingHistory { Task { await flush(); if revision == savedRevision { dismiss() } } } else { finish = true }
                }
                if editingHistory && revision != savedRevision {
                    ReppyButton(title: "Удалить черновик исправлений", icon: "trash", kind: .danger, disabled: saving || store.busy) {
                        discardCorrection = true
                    }
                }
            } else { ReppyEmpty(title: "Не удалось открыть тренировку", message: "Вернись к плану и обнови данные.") }
        }.workoutScrolling().toolbar {
            ReppyWorkoutToolbar(
                disabled: saving || store.busy || draft == nil,
                reorder: (draft?.workout.exercises.count ?? 0) > 1 ? { reorder = true } : nil,
                add: { picker = true }
            )
        }
            .onAppear { initialize() }
            .onChange(of: draft?.results) { old, _ in if old != nil { changed() } }
            .onChange(of: draft?.workout) { old, _ in
                guard let old, let draft else { return }
                // Adding and removing a set before autosave can restore the original
                // plan while the results still contain the extra row (or vice versa).
                if draft.workout != draft.session.workout_snapshot ||
                    !WorkoutExecution.validate(sessionID: sessionID, workout: draft.workout, results: draft.results) {
                    reconcileResults(previous: old)
                }
                changed()
            }
            .onChange(of: store.busy) { _, busy in
                if !editingHistory, !busy, !saving, !restoringRemote, status == .pending || status == .restored, store.error == nil, !store.conflict, revision != savedRevision { Task { await flush() } }
            }
            .onChange(of: store.networkAvailable) { _, available in if available && !editingHistory { Task { await flush() } } }
            .onChange(of: store.data.sessions.first(where: { $0.id == sessionID })?.revision) { _, _ in
                syncServerVersionIfClean()
            }
            .onDisappear {
                debounce?.cancel()
                if !completed, !didFinish, revision != savedRevision, !draftAccount.isEmpty, let draft { do { try DraftStorage.save(draft, account: draftAccount, key: draftKey) } catch { store.present(error) } }
            }
            .sheet(isPresented: $finish) {
                NavigationStack {
                    ReppyPage(back: true) {
                        ReppyTitle(text: "Завершить тренировку?")
                        if store.isTrainer { ReppyToggle(title: "Списать одно занятие", value: $charge) }
                        ReppyPicker(title: "Как прошла тренировка?", selection: $feedbackMood) {
                            Text("Без оценки").tag("")
                            ForEach(Mood.allCases, id: \.self) { Text($0.title).tag($0.rawValue) }
                        }
                        ReppyField(title: "Комментарий", text: $feedbackComment, multiline: true, characterLimit: 280)
                        ReppyButton(title: "Подтвердить завершение", kind: .primary, disabled: saving || store.busy) { Task { await complete(); if completed { finish = false } } }
                        ReppyButton(title: "Продолжить тренировку", disabled: saving || store.busy) { finish = false }
                    }
                }.presentationCornerRadius(ReppyMetrics.modalRadius).interactiveDismissDisabled(saving || store.busy)
            }
            .sheet(item: $instruction) { exercise in NavigationStack { InstructionScreen(exercise: exercise) } }
            .sheet(isPresented: $structure) {
                if draft != nil { NavigationStack { ActiveStructureScreen(selectedExerciseID: selectedExerciseID, workout: Binding(get: { draft!.workout }, set: { draft?.workout = $0 }), relationshipID: relationshipID,
                    measurementLocked: { id in draft?.results.contains { $0.exercise_instance_id == id && $0.actual_reps != 0 } == true }) } }
            }
            .sheet(isPresented: $reorder) {
                NavigationStack { ReppyExerciseOrderEditor(exercises: Binding(get: { draft?.workout.exercises ?? [] }, set: { draft?.workout.exercises = $0 })) }
            }
            .sheet(isPresented: $picker) {
                NavigationStack { ExercisePickerScreen(exercises: Binding(get: { draft?.workout.exercises ?? [] }, set: { draft?.workout.exercises = $0 }), keepLastExercise: true) }
            }
            .confirmationDialog("Удалить черновик? Сохранённый результат не изменится.", isPresented: $discardCorrection, titleVisibility: .visible) {
                Button("Удалить черновик", role: .destructive) {
                    do {
                        try DraftStorage.remove(account: draftAccount, key: draftKey)
                        savedRevision = revision
                        dismiss()
                    } catch { store.present(error) }
                }
                Button("Продолжить редактирование", role: .cancel) {}
            }
            .confirmationDialog("Изменения тренировки отличаются на двух устройствах. Выбери, какой вариант сохранить.", isPresented: $confirmReload, titleVisibility: .visible) {
                Button("Сохранить мой вариант") { Task {
                    guard let local = draft, !store.busy, !saving else { return }
                    restoringRemote = true
                    await store.reload()
                    restoringRemote = false
                    guard store.error == nil, let remote = store.data.sessions.first(where: { $0.id == sessionID }), (remote.completed_at == nil || editingHistory) else { return }
                    baseResults = store.data.sessionResults(sessionID)
                    draft = SessionDraft(session: remote, workout: local.workout, results: local.results)
                    status = .pending
                    revision += 1; savedRevision = 0
                    await flush()
                } }
                Button("Загрузить данные сервера", role: .destructive) { Task { await loadServerVersion() } }
                Button("Оставить черновик", role: .cancel) {}
            }
    }
    private var relationshipID: String { store.data.assignments.first { $0.id == draft?.session.assignment_id }?.relationship_id ?? "" }
    private func addSet(to id: String) {
        guard let index = draft?.workout.exercises.firstIndex(where: { $0.id == id }) else { return }
        let count = draft?.workout.exercises[index].plannedSets.count
        let last = draft?.results.first { $0.exercise_instance_id == id && $0.set_number == count }
        draft?.workout.exercises[index].plannedSets.append(SetPlan(targetReps: last?.actual_reps ?? 0, targetWeight: last?.actual_weight ?? 0))
    }
    private func removeLastSet(from id: String, setID: String?) {
        guard let index = draft?.workout.exercises.firstIndex(where: { $0.id == id }),
              let count = draft?.workout.exercises[index].plannedSets.count, count > 0 else { return }
        draft?.workout.exercises[index].plannedSets.removeAll { $0.id == setID }
    }
    private func moveExercise(_ id: String, by offset: Int) {
        guard let index = draft?.workout.exercises.firstIndex(where: { $0.id == id }),
              let count = draft?.workout.exercises.count, (0..<count).contains(index + offset) else { return }
        draft?.workout.exercises.swapAt(index, index + offset)
    }
    private func syncServerVersionIfClean() {
        guard !saving, !restoringRemote, revision == savedRevision,
              let current = draft?.session,
              let session = store.data.sessions.first(where: { $0.id == sessionID }),
              session.revision != current.revision else { return }
        let results = store.data.sessionResults(sessionID)
        draft = SessionDraft(session: session, workout: session.workout_snapshot, results: results)
        baseResults = results
        status = .saved
        if session.completed_at != nil && !editingHistory { completed = true }
    }
    private func loadServerVersion() async {
        guard !saving, !store.busy else { return }
        restoringRemote = true
        defer { restoringRemote = false }
        debounce?.cancel()
        await store.reload()
        guard store.error == nil, let session = store.data.sessions.first(where: { $0.id == sessionID }) else { return }
        let results = store.data.sessionResults(sessionID)
        draft = SessionDraft(session: session, workout: session.workout_snapshot, results: results)
        baseResults = results
        revision = 0; savedRevision = 0; status = .saved
        do { try DraftStorage.remove(account: store.accountKey, key: draftKey) } catch { store.present(error) }
        if session.completed_at != nil && !editingHistory { completed = true }
    }
    private func resultBinding(_ fallback: SetResult) -> Binding<SetResult> {
        Binding(get: { draft?.results.first { $0.id == fallback.id } ?? fallback }, set: { result in
            if let index = draft?.results.firstIndex(where: { $0.id == fallback.id }) { draft?.results[index] = result }
        })
    }
    private func initialize() {
        guard draft == nil, let session = store.data.sessions.first(where: { $0.id == sessionID }) else { return }
        draftAccount = store.accountKey
        if session.completed_at != nil && !editingHistory { completed = true; return }
        baseResults = store.data.sessionResults(sessionID)
        if let restored: SessionDraft = store.restoreDraft(key: draftKey) {
            if restored.matches(session, results: baseResults) {
                draft = SessionDraft(session: session, workout: session.workout_snapshot, results: baseResults)
                do { try DraftStorage.remove(account: draftAccount, key: draftKey) } catch { store.present(error) }
                return
            }
            draft = restored
            revision = 1
            if restored.session.revision != session.revision {
                // A stale local draft belongs to this editor, not the whole account.
                status = .outdatedDraft
            } else {
                status = .restored
                if !editingHistory { scheduleSave() }
            }
        } else { draft = SessionDraft(session: session, workout: session.workout_snapshot, results: store.data.sessionResults(sessionID)); reconcileResults() }
    }
    private func reconcileResults(previous: Workout? = nil) {
        guard let value = draft else { return }
        let next = WorkoutExecution.reconcile(sessionID: sessionID, previous: previous ?? value.session.workout_snapshot, proposed: value.workout, results: value.results, editingHistory: editingHistory)
        if next.workout != value.workout { draft?.workout = next.workout }
        if next.results != value.results { draft?.results = next.results }
    }
    private func changed() {
        guard let draft, (draft.session.completed_at == nil || editingHistory), !completed else { return }
        // Reverting while a write is in flight is a new edit: the pending
        // acknowledgement can still replace the value currently in the store.
        if !saving, let saved = store.data.sessions.first(where: { $0.id == sessionID }),
           draft.matches(saved, results: store.data.sessionResults(sessionID)) {
            savedRevision = revision; status = .saved
            self.draft?.session = saved
            baseResults = store.data.sessionResults(sessionID)
            do { try DraftStorage.remove(account: draftAccount, key: draftKey) } catch { store.present(error) }
            return
        }
        revision += 1
        if status != .outdatedDraft { status = .pending }
        do { try DraftStorage.save(draft, account: store.accountKey, key: draftKey) } catch { store.present(error) }
        if !editingHistory && status != .outdatedDraft { scheduleSave() }
    }
    private func scheduleSave() {
        debounce?.cancel()
        debounce = Task { try? await Task.sleep(for: .milliseconds(700)); guard !Task.isCancelled else { return }; await flush() }
    }
    private func flush() async {
        guard let value = draft, !saving, !restoringRemote, !store.busy, revision != savedRevision else { return }
        guard status != .outdatedDraft else { return }
        guard !store.conflict else { status = .conflict; return }
        saving = true; status = .saving; let version = revision
        let success = await store.run { try await store.saveProgress(value.session, workout: value.workout, results: value.results, baseResults: baseResults) }
        saving = false
        if success, let session = store.data.sessions.first(where: { $0.id == sessionID }) {
            let confirmed = store.data.sessionResults(sessionID)
            if revision != version, let current = draft {
                guard let merged = WorkoutExecution.merge(
                    base: ExecutionSnapshot(workout: value.workout, results: value.results),
                    local: ExecutionSnapshot(workout: current.workout, results: current.results),
                    remote: ExecutionSnapshot(workout: session.workout_snapshot, results: confirmed)) else {
                    store.present(APIError.conflict); status = .conflict; return
                }
                draft?.workout = merged.workout; draft?.results = merged.results
            }
            baseResults = confirmed
            draft?.session = session; savedRevision = version
            if revision == version {
                draft?.workout = session.workout_snapshot
                draft?.results = store.data.sessionResults(sessionID)
                baseResults = store.data.sessionResults(sessionID)
                status = .saved
                do { try DraftStorage.remove(account: store.accountKey, key: draftKey) } catch { store.present(error) }
            } else {
                if let draft { do { try DraftStorage.save(draft, account: store.accountKey, key: draftKey) } catch { store.present(error) } }
                await flush()
            }
        } else { status = .failed }
    }
    private func complete() async {
        guard status != .outdatedDraft else { finish = false; confirmReload = true; return }
        if var value = draft {
            value.results = value.results.map { result in var next = result; next.completed = next.actual_reps > 0; return next }
            draft = value
            revision += 1
        }
        await flush()
        guard savedRevision == revision, let session = store.data.sessions.first(where: { $0.id == sessionID }), !saving else { return }
        if await store.run({ try await store.completeSession(session, charge: charge)
            if let mood = Mood(rawValue: feedbackMood) { try await store.saveFeedback(session, mood: mood, comment: feedbackComment) }
            else if !feedbackComment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { try await store.saveFeedback(session, mood: nil, comment: feedbackComment) } }) {
            do { try DraftStorage.remove(account: store.accountKey, key: draftKey) } catch { store.present(error) }
            didFinish = true
            if let onCompleted { onCompleted() } else { completed = true }
        }
    }
    private func elapsed(from: String, now: Date) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(ReppyDate.parse(from) ?? now)))
        return ReppyElapsedTime.label(seconds: seconds)
    }
}
struct ActiveStructureScreen: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var selectedExerciseID: String? = nil
    @Binding var workout: Workout
    var relationshipID: String
    var measurementLocked: (String) -> Bool = { _ in false }
    @State private var picker = false
    @State private var reorder = false
    var body: some View {
        ReppyPage(back: true, title: "План выполнения") {
            ReppyHeading(text: "Упражнения")
            ForEach($workout.exercises) { $exercise in
                ExerciseEditorCard(exercise: $exercise, relationshipID: relationshipID, onDelete: {
                    if workout.exercises.count > 1 { workout.exercises.removeAll { $0.id == exercise.id } }
                }, canDelete: workout.exercises.count > 1, measurementLocked: measurementLocked(exercise.id), isActive: true).id(exercise.id)
            }
            ReppyButton(title: "Готово", kind: .primary) { dismiss() }
        }.workoutScrolling(initialExercise: selectedExerciseID).toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button { dismiss() } label: { Image(systemName: "xmark") }
                    .modifier(ReppySecondaryToolbarStyle())
                    .accessibilityLabel("Закрыть")
            }
            ReppyWorkoutToolbar(reorder: workout.exercises.count > 1 ? { reorder = true } : nil, add: { picker = true })
        }
        .sheet(isPresented: $reorder) { NavigationStack { ReppyExerciseOrderEditor(exercises: $workout.exercises) } }
        .sheet(isPresented: $picker) { NavigationStack { ExercisePickerScreen(exercises: $workout.exercises, keepLastExercise: true) } }
    }
}
