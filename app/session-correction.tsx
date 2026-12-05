import { DraftAccount, ClearDraftAfterSave } from './draft-account';
import { clearUiDraft, loadUiDraft, saveUiDraft } from './ui-persistence';
import { useContext, useEffect, useState, type ComponentProps } from 'react';
import ActiveWorkout from './active-workout';
import { type DemoState, type WorkoutSession, updateSessionWorkout } from './reppy-data';
import type { ReppyCommand } from './reppy-commands';
import { go, useUnsavedNavigationGuard } from './navigation';

export default function SessionCorrection({ data, session, dispatch, ...catalog }: Pick<ComponentProps<typeof ActiveWorkout>, 'onCreateCustomExercise' | 'onUpdateCustomExercise'> & { data: DemoState; session: WorkoutSession; dispatch: (command: ReppyCommand) => void }) {
  const clearAfterSave = useContext(ClearDraftAfterSave);
  const key = `correction:${useContext(DraftAccount)}:${session.id}`;
  const baseline = JSON.stringify([session.workoutSnapshot, session.results]);
  const [draft, setDraft] = useState(() => {
    const saved = loadUiDraft(key);
    const value = saved?.draft as WorkoutSession | undefined;
    return saved?.baseline === baseline && value?.id === session.id && Array.isArray(value.workoutSnapshot?.exercises) && Array.isArray(value.results)
      ? value : structuredClone(session);
  });
  const dirty = JSON.stringify([draft.workoutSnapshot, draft.results]) !== baseline;
  useEffect(() => {
    if (dirty) saveUiDraft(key, { baseline, draft });
    else clearUiDraft(key);
  }, [baseline, dirty, draft, key]);
  const back = `/trainer/sessions/${session.id}`;
  const { allowNextNavigation, discardPrompt } = useUnsavedNavigationGuard(dirty, () => clearUiDraft(key));
  const assignment = data.assignments.find((item) => item.id === session.assignmentId);
  return <>
    <ActiveWorkout {...catalog} customExercises={data.customExercises} editingHistory workout={draft.workoutSnapshot} session={draft} student={data.students.find((item) => item.id === session.studentId)} scheduledFor={assignment?.scheduledFor ?? session.startedAt.slice(0, 10)} scheduledTime={assignment?.scheduledTime} format={assignment?.format ?? 'in-person'} backPath={back}
      onStart={() => undefined} onUpdate={(_, results) => setDraft((value) => ({ ...value, results }))}
      onWorkoutUpdate={(_, workout) => setDraft((value) => updateSessionWorkout(value, workout))}
      onFinish={() => { clearAfterSave(key); dispatch({ type: 'session.progress', sessionId: session.id, workoutSnapshot: draft.workoutSnapshot, results: draft.results }); allowNextNavigation(); go(back, true); }} />
    {discardPrompt}
  </>;
}
