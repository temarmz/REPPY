import { Field } from './patterns';
import { Box, Inline, Card, Header, Heading, Small, Footer, Section, Strong } from './elements';
import { Button, IconButton, Input, Textarea } from './controls';
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { revealWorkoutControl } from '../workout-field-focus';
import ExerciseModes, { type ExerciseModePatch } from './exercise-modes';
import { getExerciseSetPlans, type SetResult, type WorkoutExercise, type WorkoutSetPlan } from '../reppy-data';
import Icon from './icon';

export function WorkoutToolbar({ onBack, backLabel = 'Назад', onReorder, onAdd, disabled = false }: {
  onBack?: () => void;
  backLabel?: string;
  onReorder?: () => void;
  onAdd: () => void;
  disabled?: boolean;
}) {
  return <Header className="workout-toolbar">
    {onBack && <IconButton className="workout-toolbar-button" icon="chevron-left" label={backLabel} onClick={onBack} />}
    <Box className="workout-toolbar-actions">
      <IconButton className="workout-toolbar-button workout-toolbar-reorder" icon="change" label="Порядок упражнений" title="Порядок упражнений" aria-haspopup="dialog" disabled={disabled || !onReorder} onClick={onReorder} />
      <IconButton className="workout-toolbar-button workout-toolbar-add" icon="plus" label="Добавить упражнение" title="Добавить упражнение" aria-haspopup="dialog" disabled={disabled} onClick={onAdd} />
    </Box>
  </Header>;
}

export function ExerciseSectionHeader() {
  return <Box className="form-section-heading exercise-section-heading"><Heading>Упражнения</Heading></Box>;
}

function EditableNumberInput({ value, onChange, inputMode = 'numeric' }: { value: number; onChange: (value: number) => void; inputMode?: 'numeric' | 'decimal' }) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(value);
  const parse = (input: string) => {
    const trimmed = input.trim();
    const pattern = inputMode === 'numeric' ? /^\d*$/ : /^\d*(?:[.,]\d*)?$/;
    const number = Number(trimmed.replace(',', '.'));
    return pattern.test(trimmed) && Number.isFinite(number) && (inputMode !== 'numeric' || number <= 2_147_483_647) ? number : null;
  };

  return <Input type="text" inputMode={inputMode} placeholder="0" value={text} aria-invalid={parse(text) === null || undefined}
    title={inputMode === 'numeric' ? 'Введи целое неотрицательное число.' : 'Введи неотрицательное число.'}
    onFocus={(event) => event.currentTarget.select()}
    onChange={(event) => {
      const next = event.target.value;
      setDraft(next);
      const number = parse(next);
      if (number !== null && number !== value) onChange(number);
    }}
    onBlur={() => setDraft(null)} onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()} />;
}

function setFieldLabel(exercise: WorkoutExercise, exerciseIndex: number, setNumber: number, weight = false) {
  const metric = weight ? 'Вес в кг' : exercise.measureType === 'duration' ? 'Секунды' : 'Повторы';
  return `${metric}, подход ${setNumber}, упражнение ${exerciseIndex + 1} — ${exercise.name}`;
}

function SetCountControl({
  exerciseName,
  count,
  canRemove,
  onRemove,
  onAdd,
}: {
  exerciseName: string;
  count: number;
  canRemove: boolean;
  onRemove: () => void;
  onAdd: () => void;
}) {
  // Keep the originating card even when the first-set button is replaced.
  // A restored draft or a remote change must not move the user's viewport.
  const pendingCard = useRef<HTMLElement | null>(null);
  const add = (event: MouseEvent<HTMLButtonElement>) => {
    pendingCard.current = event.currentTarget.closest('[data-exercise-card]');
    onAdd();
  };
  useLayoutEffect(() => {
    const row = pendingCard.current?.querySelector<HTMLElement>('.set-card:last-child');
    pendingCard.current = null;
    if (row) revealWorkoutControl(row);
  }, [count]);

  if (count === 0) {
    return <Button className="add-first-set" type="button" aria-label={`Добавить подход — ${exerciseName}`} onClick={add}><Icon name="plus" /> Добавить подход</Button>;
  }
  return (
    <Box className="set-count-control" role="group" aria-label={`Подходы — ${exerciseName}`}>
      <Inline>Подходы</Inline>
      <Box className="set-count-actions">
        <Button type="button" disabled={!canRemove} onClick={onRemove} aria-label={`Удалить последний подход — ${exerciseName}`}><Icon name="minus" /></Button>
        <Button type="button" onClick={add} aria-label={`Добавить подход — ${exerciseName}`}><Icon name="plus" /></Button>
      </Box>
    </Box>
  );
}

function ExerciseCardFrame({
  mode,
  exercise,
  index,
  metadata,
  recentlyChanged,
  children,
  footer,
  onShowInstruction,
  onShowActions,
}: {
  mode: 'plan' | 'active';
  exercise: WorkoutExercise;
  index: number;
  metadata: string;
  recentlyChanged: boolean;
  children: ReactNode;
  footer: ReactNode;
  onShowInstruction: () => void;
  onShowActions: () => void;
}) {
  const className = [
    'active-exercise-card',
    mode === 'plan' ? 'plan-exercise-card' : '',
    recentlyChanged ? 'recently-moved' : '',
  ].filter(Boolean).join(' ');

  return (
    <Card
      className={className}
      data-exercise-card={mode}
      data-plan-exercise={mode === 'plan' ? exercise.id : undefined}
      data-active-exercise={mode === 'active' ? exercise.id : undefined}
    >
      <Header className="active-exercise-card-header">
        <Inline className="active-exercise-number">{String(index + 1).padStart(2, '0')}</Inline>
        <Box><Heading>{exercise.name}</Heading><Small className="active-exercise-meta">{metadata}</Small></Box>
        <Box className="active-exercise-corner-actions">
          <Box className="exercise-info-controls">
          <Button className="exercise-help" type="button" aria-haspopup="dialog" onClick={onShowInstruction} aria-label={'Как выполнять — ' + exercise.name}><Icon name="help" /></Button>
          <Button className="exercise-menu" type="button" aria-haspopup="dialog" onClick={onShowActions} aria-label={'Действия — ' + exercise.name}><Icon name="more" /></Button>
          </Box>
        </Box>
      </Header>
      {children}
      {footer}
    </Card>
  );
}

function ExerciseCommentButton({ exercise, open, onToggle }: { exercise: WorkoutExercise; open: boolean; onToggle: () => void }) {
  return <Button className={'exercise-comment-button' + (exercise.coachNote ? ' has-value' : '')} type="button" aria-expanded={open} onClick={onToggle}><Icon name="edit" /> {open ? 'Скрыть комментарий' : exercise.coachNote ? 'Показать комментарий' : 'Добавить комментарий'}</Button>;
}

function ExerciseComment({ exercise, onNoteChange }: { exercise: WorkoutExercise; onNoteChange: (note: string) => void }) {
  return <Field label="Комментарий к упражнению" className="active-comment-field" characterCount={{ length: exercise.coachNote?.length ?? 0, limit: 240 }}><Textarea maxLength={240} value={exercise.coachNote ?? ''} onChange={(event) => onNoteChange(event.target.value)} placeholder="Например: держи локти вдоль тела" autoFocus /></Field>;
}

type SharedExerciseCardProps = {
  exercise: WorkoutExercise;
  metadata: string;
  index: number;
  totalExercises: number;
  recentlyMoved: boolean;
  onShowInstruction: () => void;
  onShowActions: () => void;
  onReorder?: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onNoteChange: (note: string) => void;
  onAddSet: () => void;
  canRemoveSet: boolean;
  onRemoveSet: () => void;
};

export function PlanExerciseCard({
  exercise,
  metadata,
  index,
  recentlyMoved,
  onShowInstruction,
  onShowActions,
  onNoteChange,
  onSetChange,
  onModeChange,
  onAddSet,
  canRemoveSet,
  onRemoveSet,
}: SharedExerciseCardProps & {
  onSetChange: (index: number, patch: Partial<WorkoutSetPlan>) => void;
  onModeChange: (patch: ExerciseModePatch) => void;
}) {
  const [commentOpen, setCommentOpen] = useState(Boolean(exercise.coachNote));
  const bodyweight = exercise.loadMode === 'bodyweight';
  const plans = getExerciseSetPlans(exercise);
  return (
    <ExerciseCardFrame
      mode="plan"
      exercise={exercise}
      index={index}
      metadata={metadata}
      recentlyChanged={recentlyMoved}
      onShowInstruction={onShowInstruction}
      onShowActions={onShowActions}
      footer={<Footer className="active-exercise-footer-actions"><ExerciseCommentButton exercise={exercise} open={commentOpen} onToggle={() => setCommentOpen((current) => !current)} /><SetCountControl exerciseName={exercise.name} count={plans.length} canRemove={canRemoveSet} onRemove={onRemoveSet} onAdd={onAddSet} /></Footer>}
    >
      <ExerciseModes loadMode={exercise.loadMode} measureType={exercise.measureType} onChange={onModeChange} />
      {plans.length > 0 && <Section className="active-card-sets plan-card-sets">
        <Box className="set-columns" aria-hidden="true">
          <Inline>№</Inline>
          <Box className={'set-metrics ' + (bodyweight ? 'single-metric' : '')}>
            <Inline>{exercise.measureType === 'duration' ? 'СЕК.' : 'ПОВТОРЫ'}</Inline>
            {!bodyweight && <Inline>КГ</Inline>}
          </Box>
        </Box>
        {plans.map((set, setIndex) => (
          <Card className={'set-card plan-set-card ' + (bodyweight ? 'bodyweight' : '')} key={setIndex}>
            <Box className="set-number"><Strong>{setIndex + 1}</Strong></Box>
            <Box className={'set-metrics ' + (bodyweight ? 'single-metric' : '')}>
              <Field label={setFieldLabel(exercise, index, setIndex + 1)}><EditableNumberInput value={set.targetReps} inputMode="numeric" onChange={(targetReps) => onSetChange(setIndex, { targetReps })} /></Field>
              {!bodyweight && <Field label={setFieldLabel(exercise, index, setIndex + 1, true)}><EditableNumberInput value={set.targetWeight} inputMode="decimal" onChange={(targetWeight) => onSetChange(setIndex, { targetWeight })} /></Field>}
            </Box>
          </Card>
        ))}
      </Section>}
      {commentOpen && <ExerciseComment exercise={exercise} onNoteChange={onNoteChange} />}
    </ExerciseCardFrame>
  );
}

export function ActiveExerciseCard({
  exercise,
  metadata,
  index,
  results,
  recentlyMoved,
  onNoteChange,
  onResultChange,
  onShowInstruction,
  onShowActions,
  onAddSet,
  canRemoveSet,
  onRemoveSet,
}: SharedExerciseCardProps & {
  results: SetResult[];
  onResultChange: (setNumber: number, patch: Partial<SetResult>) => void;
}) {
  const [commentOpen, setCommentOpen] = useState(false);

  return (
    <ExerciseCardFrame
      mode="active"
      exercise={exercise}
      index={index}
      metadata={metadata}
      recentlyChanged={recentlyMoved}
      onShowInstruction={onShowInstruction}
      onShowActions={onShowActions}
      footer={<Footer className="active-exercise-footer-actions"><ExerciseCommentButton exercise={exercise} open={commentOpen} onToggle={() => setCommentOpen((current) => !current)} /><SetCountControl exerciseName={exercise.name} count={results.length} canRemove={canRemoveSet} onRemove={onRemoveSet} onAdd={onAddSet} /></Footer>}
    >
      {results.length === 0 ? <Small>Подходы не заданы</Small> : <Section className="active-card-sets plan-card-sets">
        <Box className="set-columns" aria-hidden="true">
          <Inline>№</Inline>
          <Box className={'set-metrics ' + (exercise.loadMode === 'bodyweight' ? 'single-metric' : '')}>
            <Inline>{exercise.measureType === 'duration' ? 'СЕК.' : 'ПОВТОРЫ'}</Inline>
            {exercise.loadMode !== 'bodyweight' && <Inline>КГ</Inline>}
          </Box>
        </Box>
        {results.map((result) => (
          <Card className="set-card plan-set-card" key={result.setNumber}>
            <Box className="set-number"><Strong>{result.setNumber}</Strong></Box>
            <Box className={'set-metrics ' + (exercise.loadMode === 'bodyweight' ? 'single-metric' : '')}>
              <Field label={setFieldLabel(exercise, index, result.setNumber)}><EditableNumberInput value={result.actualReps} inputMode="numeric" onChange={(actualReps) => onResultChange(result.setNumber, { actualReps })} /></Field>
              {exercise.loadMode !== 'bodyweight' && <Field label={setFieldLabel(exercise, index, result.setNumber, true)}><EditableNumberInput value={result.actualWeight} inputMode="decimal" onChange={(actualWeight) => onResultChange(result.setNumber, { actualWeight })} /></Field>}
            </Box>
          </Card>
        ))}
      </Section>}
      {commentOpen && <ExerciseComment exercise={exercise} onNoteChange={onNoteChange} />}
    </ExerciseCardFrame>
  );
}
