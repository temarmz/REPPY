import { DraftAccount, ClearDraftAfterSave } from './draft-account';
import { clearUiDraft, loadUiDraft, saveUiDraft } from './ui-persistence';
import { useContext, useEffect, useRef, useState, type ComponentProps } from 'react';
import ActiveWorkout from './active-workout';
import { type DemoState, type WorkoutSession, updateSessionWorkout } from './reppy-data';
import type { ReppyCommand } from './reppy-commands';
import { go, useUnsavedNavigationGuard } from './navigation';
import { actualSetLabel } from './workout-display';
import { ActionButton, Textarea } from './ui/controls';
import { Box, Paragraph } from './ui/elements';
import ModalFrame from './ui/modal-frame';
import { Field } from './ui/patterns';
import { PersistencePhaseContext } from './ui/app-status';

type Correction = { baseline: string; draft: WorkoutSession };

function version(session: WorkoutSession) {
  return JSON.stringify([session.workoutSnapshot, session.results]);
}

function comparison(session: WorkoutSession) {
  return [session.workoutSnapshot.name, ...session.workoutSnapshot.exercises.map((exercise, index) => {
    const sets = session.results.filter(item => item.exerciseId === exercise.id)
      .map(item => `${item.setNumber}. ${actualSetLabel(exercise, item)}`);
    return [`${index + 1}. ${exercise.name}`, exercise.coachNote, ...sets].filter(Boolean).join('\n');
  })].join('\n');
}

export default function SessionCorrection({ data, session, dispatch, ...catalog }: Pick<ComponentProps<typeof ActiveWorkout>, 'onCreateCustomExercise' | 'onUpdateCustomExercise'> & { data: DemoState; session: WorkoutSession; dispatch: (command: ReppyCommand) => void }) {
  const clearAfterSave = useContext(ClearDraftAfterSave);
  const phase = useContext(PersistencePhaseContext);
  const key = `correction:${useContext(DraftAccount)}:${session.id}`;
  const current = version(session);
  const [edit, setEdit] = useState<Correction | null>(() => {
    const saved = loadUiDraft(key);
    const draft = saved?.draft as WorkoutSession | undefined;
    return typeof saved?.baseline === 'string' && draft?.id === session.id && Array.isArray(draft.workoutSnapshot?.exercises) && Array.isArray(draft.results)
      ? { baseline: saved.baseline, draft } : null;
  });
  const [dismissed, setDismissed] = useState<string | null>(null);
  const submitting = useRef(false);
  const draft = edit?.draft ?? session;
  const dirty = edit !== null && version(draft) !== current;
  const conflict = dirty && edit.baseline !== current;
  // The key is shared by tabs. Opening/restoring a form is read-only, and
  // only the tab whose exact version is still stored may acknowledge it.
  const ownsDraft = () => edit !== null && JSON.stringify(loadUiDraft(key)) === JSON.stringify(edit);
  const discard = () => { if (ownsDraft()) clearUiDraft(key); };
  useEffect(() => {
    // An optimistic echo is not an acknowledgement. Pending submissions are
    // cleared by ClearDraftAfterSave, and a newer draft in another tab wins.
    if (!edit || dirty || phase !== 'idle' || submitting.current) return;
    if (JSON.stringify(loadUiDraft(key)) === JSON.stringify(edit)) clearUiDraft(key);
    setEdit(null);
  }, [dirty, edit, key, phase]);
  const change = (next: WorkoutSession) => {
    if (version(next) === current) {
      discard();
      setEdit(null);
    } else {
      const updated = { baseline: edit?.baseline ?? current, draft: next };
      saveUiDraft(key, updated);
      setEdit(updated);
    }
  };
  const back = `/trainer/sessions/${session.id}`;
  const { allowNextNavigation, discardPrompt } = useUnsavedNavigationGuard(dirty, discard);
  const assignment = data.assignments.find((item) => item.id === session.assignmentId);
  const cancel = () => setDismissed(current);
  const keepDraft = () => {
    const updated = { baseline: current, draft };
    if (ownsDraft()) saveUiDraft(key, updated);
    setEdit(updated);
    setDismissed(null);
  };
  const save = () => {
    if (conflict) { setDismissed(null); return; }
    if (submitting.current) return;
    submitting.current = true;
    if (dirty) {
      if (ownsDraft()) clearAfterSave(key);
      dispatch({ type: 'session.progress', sessionId: session.id, workoutSnapshot: draft.workoutSnapshot, results: draft.results });
    }
    allowNextNavigation();
    go(back, true);
  };
  return <>
    <ActiveWorkout {...catalog} customExercises={data.customExercises} editingHistory correctionDirty={dirty} workout={draft.workoutSnapshot} session={draft} student={data.students.find((item) => item.id === session.studentId)} scheduledFor={assignment?.scheduledFor ?? session.startedAt.slice(0, 10)} scheduledTime={assignment?.scheduledTime} format={assignment?.format ?? 'in-person'} backPath={back}
      onStart={() => undefined} onUpdate={(_, results) => change({ ...draft, results })}
      onWorkoutUpdate={(_, workout) => change(updateSessionWorkout(draft, workout))}
      onFinish={save} />
    {conflict && dismissed !== current && <ModalFrame title="Результат изменился" className="notes-conflict-modal" onClose={cancel}>
      <Paragraph>Черновик заменит результат только после сохранения. Загрузка актуальной версии удалит черновик.</Paragraph>
      <Field label="Мой черновик"><Textarea rows={5} className="notes-conflict-text" value={comparison(draft)} readOnly /></Field>
      <Field label="Актуальный результат"><Textarea rows={5} className="notes-conflict-text" value={comparison(session)} readOnly /></Field>
      <Box className="notes-conflict-actions">
        <ActionButton onClick={keepDraft}>Оставить мой черновик</ActionButton>
        <ActionButton variant="secondary" onClick={() => { change(session); setDismissed(null); }}>Загрузить актуальную версию</ActionButton>
        <ActionButton variant="secondary" onClick={cancel}>Отмена</ActionButton>
      </Box>
    </ModalFrame>}
    {discardPrompt}
  </>;
}
