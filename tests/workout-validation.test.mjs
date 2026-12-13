import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialState, createWorkoutSession, migrateDemoState, workoutFromSession } from '../app/reppy-data.ts';
import { applyReppyCommand } from '../app/reppy-commands.ts';
import { collectExerciseProgress } from '../app/exercise-progress.ts';

test('invalid submission creates nothing; correcting and retrying creates exactly one assignment', () => {
  const state = createInitialState();
  const assignment = structuredClone(state.assignments[0]);
  assignment.id = crypto.randomUUID();
  const command = { type: 'assignment.create', assignment };
  for (const [targetReps, targetWeight] of [[-1, 0], [1.5, 0], [NaN, 0], [0, -1], [0, Infinity], [1, NaN]]) {
    assignment.workoutSnapshot.exercises[0].plannedSets[0] = { targetReps, targetWeight };
    assert.throws(() => applyReppyCommand(state, command), /Количество и вес не могут быть отрицательными/);
    assert.equal(state.assignments.some(a => a.id === assignment.id), false);
  }
  assignment.workoutSnapshot.exercises[0].plannedSets[0] = { targetReps: 8, targetWeight: 0 };
  const saved = applyReppyCommand(state, command);
  assert.equal(applyReppyCommand(saved, command).assignments.filter(a => a.id === assignment.id).length, 1);
});

for (const measureType of ['reps', 'duration']) {
  for (const weight of [null, 0, 7.5]) {
    test(`save, start and complete without adding progress: ${measureType}, ${weight === null ? 'no sets' : 'zero at ' + weight + ' kg'}`, () => {
      const state = createInitialState();
      const assignment = structuredClone(state.assignments.find(a => a.status === 'assigned'));
      assignment.id = crypto.randomUUID();
      const plannedSets = weight === null ? [] : [{ targetReps: 0, targetWeight: weight }];
      assignment.workoutSnapshot.exercises = [{ ...assignment.workoutSnapshot.exercises[0], loadMode: 'external', measureType, plannedSets }];
      const saved = applyReppyCommand(state, { type: 'assignment.create', assignment });
      const session = createWorkoutSession(assignment, saved.assignments.at(-1).workoutSnapshot, 'student');
      const started = applyReppyCommand(saved, { type: 'session.start', session });
      const finished = applyReppyCommand(started, {
        type: 'session.complete', sessionId: session.id, assignmentId: assignment.id, completedAt: new Date().toISOString(),
        chargeSubscription: false, workoutName: assignment.workoutSnapshot.name,
      });
      const reopened = migrateDemoState(JSON.parse(JSON.stringify(finished))).sessions.find(s => s.id === session.id);
      assert.ok(reopened.completedAt);
      assert.deepEqual(reopened.results, weight === null ? [] : [{
        exerciseId: assignment.workoutSnapshot.exercises[0].id, setNumber: 1, actualReps: 0, actualWeight: weight, completed: false,
      }]);
      assert.deepEqual(workoutFromSession(reopened).exercises[0].plannedSets, plannedSets);
      assert.deepEqual(collectExerciseProgress([reopened], assignment.studentId), []);
    });
  }
}
