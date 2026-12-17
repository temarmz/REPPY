import ExerciseOrderEditor from './ui/exercise-order-editor';
import { Badge } from './ui/patterns';
import { Page, Box, Inline, Time, Section, PageTitle, Footer } from './ui/elements';
import { useContext, useEffect, useRef, useState } from 'react';
import {
  cloneWorkout,
  formatCalendarDay,
  getExerciseSetPlans,
  normalizeWorkoutExercise,
  withExerciseSetPlans,
  type SetResult,
  type MoodRating,
  type ExerciseDefinition,
  type Student,
  type TrainingFormat,
  type Workout,
  type WorkoutExercise,
  type WorkoutSetPlan,
  type WorkoutSession,
} from './reppy-data';
import Icon from './ui/icon';
import { MOODS } from './mood';
import { SelectOption } from './ui/elements';
import { Field } from './ui/patterns';
import { ActiveExerciseCard, ExerciseSectionHeader, WorkoutToolbar } from './ui/workout-exercise-card';
import ModalFrame from './ui/modal-frame';
import { ActionButton, Button, Select, Textarea, TextField, Switch } from './ui/controls';
import ExerciseInstructionModal from './ui/exercise-instruction-modal';
import { ExerciseActionsModal, ExercisePicker, type ExercisePickerChoice } from './exercise-picker';
import { goBack, useRoutePath } from './navigation';
import { LoadingScreen } from './onboarding-screens';
import { PersistencePhaseContext, useOnlineStatus } from './ui/app-status';
import { DraftAccount, useAccountDraftKey } from './draft-account';
import {
  clearUiDraft,
  loadUiDraft,
  loadWorkoutPicker,
  saveUiDraft,
  saveWorkoutPicker,
} from './ui-persistence';
import {
  exerciseMetadata,
  formatElapsedTime,
} from './workout-display';

type WorkoutFinishOptions = {
  chargeSubscription: boolean;
  mood?: MoodRating;
  comment?: string;
};

export default function ActiveWorkout({
  workout,
  session,
  student,
  scheduledFor,
  scheduledTime,
  format,
  backPath,
  onStart,
  onUpdate,
  onWorkoutUpdate,
  onFinish,
  trainerCanWaiveCharge = false,
  localOnly = false,
  editingHistory = false,
  correctionDirty = false,
  customExercises = [],
  onCreateCustomExercise,
  onUpdateCustomExercise,
}: {
  workout: Workout;
  session?: WorkoutSession;
  student?: Student;
  scheduledFor: string;
  scheduledTime?: string;
  format: TrainingFormat;
  backPath: string;
  onStart: () => void;
  onUpdate: (sessionId: string, results: SetResult[]) => void;
  onWorkoutUpdate: (sessionId: string, workout: Workout) => void;
  onFinish: (sessionId: string, options: WorkoutFinishOptions) => void;
  trainerCanWaiveCharge?: boolean;
  localOnly?: boolean;
  editingHistory?: boolean;
  correctionDirty?: boolean;
  balance?: number;
  customExercises?: ExerciseDefinition[];
  onCreateCustomExercise?: (definition: ExerciseDefinition) => void;
  onUpdateCustomExercise?: (definition: ExerciseDefinition) => void;
}) {
  const account = useContext(DraftAccount);
  const online = useOnlineStatus();
  const pickerPersistenceKey = useAccountDraftKey(`active:${useRoutePath()}`);
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  const [pickerAfterId, setPickerAfterId] = useState<string | null>(() => {
    const stored = loadWorkoutPicker(pickerPersistenceKey);
    return stored && stored !== 'start' && workout.exercises.some((exercise) => exercise.id === stored) ? stored : null;
  });
  const [instructionExercise, setInstructionExercise] = useState<WorkoutExercise | null>(() => {
    const stored = loadUiDraft(`instruction:${pickerPersistenceKey}`);
    return workout.exercises.find((exercise) => exercise.id === stored?.exerciseId) ?? null;
  });
  const [orderOpen, setOrderOpen] = useState(false);
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const [actionExerciseId, setActionExerciseId] = useState<string | null>(null);
  const [recentlyMovedId, setRecentlyMovedId] = useState<string | null>(null);
  const [finishOpen, setFinishOpen] = useState(false);
  const persistencePhase = useContext(PersistencePhaseContext);
  const saveState = persistencePhase === 'error' ? 'error' : !online ? 'offline'
    : correctionDirty || localOnly ? 'draft' : persistencePhase === 'idle' ? 'saved' : 'saving';
  const saveLabel = { error: localOnly ? 'Не отправлено' : 'Не сохранено', offline: 'Нет сети', draft: 'Черновик', saved: 'Сохранено', saving: 'Сохраняем…' }[saveState];
  const finishDisabled = localOnly || (account !== 'demo' && !online) || persistencePhase === 'error' || persistencePhase === 'loading';
  const moveHighlightTimer = useRef<number | null>(null);
  const startRequested = useRef(false);
  const startedAt = session?.startedAt;
  const completedAt = editingHistory ? session?.completedAt : undefined;

  useEffect(() => {
    if (!session && !startRequested.current) {
      startRequested.current = true;
      onStart();
    }
  }, [session, onStart]);

  useEffect(() => {
    if (!startedAt || completedAt) return;
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt, completedAt]);

  useEffect(() => () => {
    if (moveHighlightTimer.current) window.clearTimeout(moveHighlightTimer.current);
  }, []);

  useEffect(() => {
    saveWorkoutPicker(pickerPersistenceKey, pickerAfterId);
  }, [pickerAfterId, pickerPersistenceKey]);

  useEffect(() => {
    if (instructionExercise) saveUiDraft(`instruction:${pickerPersistenceKey}`, { exerciseId: instructionExercise.id });
    else clearUiDraft(`instruction:${pickerPersistenceKey}`);
  }, [instructionExercise, pickerPersistenceKey]);

  if (!session || !workout.exercises.length) {
    return <LoadingScreen message="Готовим тренировку…" />;
  }

  const elapsed = formatElapsedTime(session.startedAt, completedAt ? new Date(completedAt).getTime() : currentTime);

  const updateWorkout = (exercises: WorkoutExercise[]) => {
    if (!exercises.length) return;
    onWorkoutUpdate(session.id, { ...cloneWorkout(workout), exercises });
  };

  const updateExerciseNote = (exerciseId: string, coachNote: string) => {
    if (workout.exercises.find((exercise) => exercise.id === exerciseId)?.coachNote === coachNote) return;
    updateWorkout(workout.exercises.map((exercise) => exercise.id === exerciseId ? { ...exercise, coachNote } : exercise));
  };

  const updateExerciseSets = (exerciseId: string, update: (plans: WorkoutSetPlan[]) => WorkoutSetPlan[]) => {
    updateWorkout(workout.exercises.map((exercise) => {
      const plans = session.results
        .filter((result) => result.exerciseId === exercise.id)
        .sort((a, b) => a.setNumber - b.setNumber)
        .map((result) => getExerciseSetPlans(exercise)[result.setNumber - 1] ?? { targetReps: 0, targetWeight: 0 });
      return withExerciseSetPlans(exercise, exercise.id === exerciseId ? update(plans) : plans);
    }));
  };

  const updateResult = (exerciseId: string, setNumber: number, patch: Partial<SetResult>) => {
    const current = session.results.find((result) => result.exerciseId === exerciseId && result.setNumber === setNumber);
    if (!current || Object.entries(patch).every(([key, value]) => current[key as keyof SetResult] === value)) return;
    onUpdate(session.id, session.results.map((result) => result.exerciseId === exerciseId && result.setNumber === setNumber ? { ...result, ...patch, completed: Boolean(session.completedAt) && (patch.actualReps ?? result.actualReps) > 0 } : result));
  };

  const focusExercise = (exerciseId: string) => {
    setRecentlyMovedId(exerciseId);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      if (document.querySelector('.modal-layer-root')) return;
      document.querySelector(`[data-active-exercise="${exerciseId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
    if (moveHighlightTimer.current) window.clearTimeout(moveHighlightTimer.current);
    moveHighlightTimer.current = window.setTimeout(() => setRecentlyMovedId(null), 1000);
  };

  const moveExercise = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= workout.exercises.length) return;
    const next = workout.exercises.map((exercise) => ({ ...exercise }));
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    updateWorkout(next);
    focusExercise(moved.id);
  };

  const measurementLocked = (exerciseId: string) => session.results.some(
    (result) => result.exerciseId === exerciseId && result.actualReps !== 0,
  );

  const addExerciseAfter = (definition: ExercisePickerChoice) => {
    if (!pickerAfterId && !replacingId) return;
    const afterIndex = workout.exercises.findIndex((exercise) => exercise.id === pickerAfterId);
    const loadMode = definition.loadMode ?? (definition.equipment === 'Свой вес' ? 'bodyweight' : 'external');
    const nextExercise = normalizeWorkoutExercise({
      id: crypto.randomUUID(),
      exerciseId: definition.id,
      name: definition.name,
      primaryMuscle: definition.primaryMuscle,
      muscleGroups: definition.muscleGroups,
      equipment: definition.equipment,
      loadMode,
      measureType: definition.measureType ?? 'reps',
      plannedSets: [],
      coachNote: '',
    });
    const next = workout.exercises.map((exercise) => ({ ...exercise }));
    if (replacingId) {
      const index = next.findIndex((exercise) => exercise.id === replacingId);
      if (index >= 0) {
        const previous = next[index];
        if (measurementLocked(previous.id)) nextExercise.measureType = previous.measureType;
        if (editingHistory) nextExercise.id = previous.id;
        const sameMeasurement = nextExercise.measureType === previous.measureType;
        next[index] = withExerciseSetPlans(nextExercise, getExerciseSetPlans(previous).map(
          (set) => sameMeasurement ? set : { ...set, targetReps: 0 },
        ));
      }
      updateWorkout(next);
      setReplacingId(null);
      return;
    }
    next.splice(afterIndex + 1, 0, nextExercise);
    updateWorkout(next);
    setPickerAfterId(nextExercise.id);
    focusExercise(nextExercise.id);
  };

  const actionExercise = workout.exercises.find((exercise) => exercise.id === actionExerciseId);
  const canRemovePickedExercise = (exerciseId: string) => {
    const item = workout.exercises.findLast((exercise) => exercise.exerciseId === exerciseId);
    return Boolean(item && workout.exercises.length > 1);
  };
  const removePickedExercise = (exerciseId: string) => {
    const index = workout.exercises.findLastIndex((exercise) => exercise.exerciseId === exerciseId);
    if (index < 0 || workout.exercises.length <= 1) return;
    const item = workout.exercises[index];
    updateWorkout(workout.exercises.filter((_, current) => current !== index));
    if (pickerAfterId === item.id) setPickerAfterId(workout.exercises[index - 1]?.id ?? workout.exercises.find((exercise) => exercise.id !== item.id)?.id ?? null);
  };
  const actionDeleteDisabledReason = workout.exercises.length <= 1
      ? 'В тренировке должно остаться хотя бы одно упражнение'
      : undefined;

  return (
    <Page className="active-workout-page active-workout-list-page">
      <WorkoutToolbar
        onBack={() => goBack(backPath)}
        backLabel="Вернуться назад"
        onReorder={workout.exercises.length > 1 ? () => setOrderOpen(true) : undefined}
        onAdd={() => setPickerAfterId(workout.exercises.at(-1)?.id ?? 'start')}
      />
      <Section className="active-workout-overview">
        <Inline className="active-workout-context">{[student?.name, editingHistory && 'По плану', formatCalendarDay(scheduledFor), format === 'online' ? 'Онлайн' : scheduledTime].filter(Boolean).join(' · ')}</Inline>
        {editingHistory ? <TextField id="correction-workout-name" label="Название тренировки" value={workout.name} onChange={(event) => onWorkoutUpdate(session.id, { ...workout, name: event.target.value })} /> : <PageTitle>{workout.name}</PageTitle>}
        <Box className="active-workout-metadata">
          <Time dateTime={'PT' + elapsed.elapsedSeconds + 'S'} aria-label={'Прошло ' + elapsed.label}><Icon name="history" />{elapsed.label}</Time>
          <Badge className={`save-state ${saveState}`} role="status">{saveLabel}</Badge>
        </Box>
      </Section>
      <ExerciseSectionHeader />

      <Section className="active-exercise-list">
        {workout.exercises.map((exercise, index) => {
          const exerciseResults = session.results.filter((result) => result.exerciseId === exercise.id);
          return (
            <ActiveExerciseCard
              key={exercise.id}
              exercise={exercise}
              metadata={exerciseMetadata(exercise)}
              index={index}
              totalExercises={workout.exercises.length}
              results={exerciseResults}
              recentlyMoved={recentlyMovedId === exercise.id}
              onNoteChange={(coachNote) => updateExerciseNote(exercise.id, coachNote)}
              onResultChange={(setNumber, patch) => updateResult(exercise.id, setNumber, patch)}
              onShowInstruction={() => setInstructionExercise(exercise)}
              onShowActions={() => setActionExerciseId(exercise.id)}
            onReorder={() => setOrderOpen(true)}
              onAddSet={() => updateExerciseSets(exercise.id, (plans) => { const last = exerciseResults.at(-1); return [...plans, last ? { targetReps: last.actualReps, targetWeight: last.actualWeight } : { targetReps: 0, targetWeight: 0 }]; })}
              canRemoveSet={exerciseResults.length > 0}
              onRemoveSet={() => updateExerciseSets(exercise.id, (plans) => plans.slice(0, -1))}
              onMoveUp={() => moveExercise(index, index - 1)}
              onMoveDown={() => moveExercise(index, index + 1)}
            />
          );
        })}
      </Section>

      {orderOpen && <ExerciseOrderEditor exercises={workout.exercises} onChange={updateWorkout} onClose={() => setOrderOpen(false)} />}
      {pickerAfterId && <ExercisePicker persistenceKey={`picker:${pickerPersistenceKey}`} exercises={workout.exercises} customExercises={customExercises} onCreateCustom={onCreateCustomExercise} onUpdateCustom={onUpdateCustomExercise} onClose={() => setPickerAfterId(null)} onSelect={addExerciseAfter} onRemove={removePickedExercise} canRemove={canRemovePickedExercise} />}
      {replacingId && <ExercisePicker singleChoice onCreateCustom={onCreateCustomExercise} onUpdateCustom={onUpdateCustomExercise} exercises={workout.exercises} customExercises={customExercises} onClose={() => setReplacingId(null)} onSelect={addExerciseAfter} onRemove={() => {}} canRemove={() => false} />}
      {instructionExercise && <ExerciseInstructionModal
        exercise={instructionExercise}
        studentId={student?.id}
        editable={trainerCanWaiveCharge}
        persistenceKey={`instruction:${pickerPersistenceKey}:${instructionExercise.id}`}
        onClose={() => setInstructionExercise(null)}
        onSave={(patch) => updateWorkout(workout.exercises.map((exercise) => exercise.id === instructionExercise.id ? { ...exercise, ...patch } : exercise))}
      />}
      {actionExercise && <ExerciseActionsModal
        exercise={actionExercise}
        measurementLocked={measurementLocked(actionExercise.id)}
        onModeChange={(patch) => {
          if (patch.measureType && measurementLocked(actionExercise.id)) return;
          updateWorkout(workout.exercises.map((exercise) => {
            if (exercise.id !== actionExercise.id) return exercise;
            const updated = { ...exercise, ...patch };
            return updated.measureType === exercise.measureType ? updated : withExerciseSetPlans(updated,
              getExerciseSetPlans(exercise).map((set) => ({ ...set, targetReps: 0 })));
          }));
        }}
        onReplaceExercise={() => { setReplacingId(actionExercise.id); setActionExerciseId(null); }}
        deleteDisabledReason={actionDeleteDisabledReason}
        onClose={() => setActionExerciseId(null)}
        onDeleteExercise={() => {
          setActionExerciseId(null);
          updateWorkout(workout.exercises.filter((item) => item.id !== actionExercise.id));
        }}
      />}
      {finishOpen && <FinishWorkoutModal
        canWaiveCharge={trainerCanWaiveCharge}
        disabled={finishDisabled}
        onClose={() => setFinishOpen(false)}
        onFinish={(options) => {
          setFinishOpen(false);
          onFinish(session.id, options);
        }}
      />}

      <Footer className="exercise-navigation single-action">
        <Button className="finish-workout" type="button" disabled={finishDisabled || (editingHistory && !workout.name.trim())} onClick={() => editingHistory ? onFinish(session.id, { chargeSubscription: false }) : setFinishOpen(true)}><Icon name="check" /> {editingHistory ? 'Сохранить исправления' : 'Завершить тренировку'}</Button>
      </Footer>
    </Page>
  );
}

function FinishWorkoutModal({ canWaiveCharge, disabled, onClose, onFinish }: { canWaiveCharge: boolean; disabled: boolean; onClose: () => void; onFinish: (options: WorkoutFinishOptions) => void }) {
  const [chargeSubscription, setCharge] = useState(true);
  const [mood, setMood] = useState<MoodRating | ''>('');
  const [comment, setComment] = useState('');
  return (
    <ModalFrame title="Завершить тренировку?" className="finish-workout-sheet" ariaLabel="Завершение тренировки" onClose={onClose}>
      {canWaiveCharge && <Switch checked={chargeSubscription} onCheckedChange={setCharge}>Списать одно занятие</Switch>}
      <Field label="Как прошла тренировка?"><Select aria-label="Как прошла тренировка?" value={mood} onChange={(event) => setMood(event.target.value as MoodRating | '')}><SelectOption value="">Без оценки</SelectOption>{MOODS.map((item) => <SelectOption key={item.value} value={item.value}>{item.label}</SelectOption>)}</Select></Field>
      <Field label="Комментарий" characterCount={{ length: comment.length, limit: 280 }}><Textarea aria-label="Комментарий о тренировке" maxLength={280} value={comment} onChange={(event) => setComment(event.target.value)} /></Field>
      <Box className="finish-subscription-actions">
        {disabled && <Inline role="status">Для завершения дождись синхронизации тренировки.</Inline>}
        <ActionButton icon="check" disabled={disabled} onClick={() => onFinish({ chargeSubscription, mood: mood || undefined, comment })}>Подтвердить завершение</ActionButton>
        <ActionButton variant="secondary" onClick={onClose}>Продолжить тренировку</ActionButton>
      </Box>
    </ModalFrame>
  );
}
