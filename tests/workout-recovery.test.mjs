import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState, createWorkoutSession, updateSessionWorkout } from '../app/reppy-data.ts';
import { readRecovery, withWorkoutRecovery } from '../app/workout-recovery.ts';

function fixture() {
  const values = new Map(), writes = [];
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const server = createInitialState();
  const assignment = server.assignments.find(item => item.status === 'assigned' && item.workoutSnapshot.exercises[0]?.plannedSets.length);
  const started = createWorkoutSession(assignment, assignment.workoutSnapshot, 'student');
  server.students[0].phone = 'sensitive';
  server.students[0].contraindications = 'medical';
  server.role = 'student';
  server.sessions = [...server.sessions.filter(item => item.completedAt), started];
  const backend = {
    async load() { return structuredClone(server); },
    async execute(command, state) {
      writes.push(command);
      const session = state.sessions.find(s => s.id === command.sessionId);
      server.sessions = server.sessions.map(s => s.id === session.id ? structuredClone(session) : s);
    },
  };
  let online = true;
  const open = (id = 'a') => withWorkoutRecovery(backend, { id, role: 'student' }, storage, () => online);
  const disconnect = () => { online = false; };
  const reconnect = () => { online = true; };
  const progress = { type: 'session.progress', sessionId: started.id };
  return { started, server, backend, storage, open, writes, disconnect, reconnect, progress, values };
}

async function edit(f) {
  const first = f.open();
  const initial = await first.load();
  const workout = structuredClone(f.started.workoutSnapshot);
  workout.exercises[0].plannedSets.push({ targetReps: 8, targetWeight: 3 });
  const session = updateSessionWorkout(f.started, workout);
  session.results[0].actualReps = 52;
  f.disconnect();
  first.workoutRecovery.stage(session, initial);
  return session;
}

test('offline picker keeps the last server catalog for this account without caching the private library', async () => {
  const f = fixture();
  const definition = { id: 'new-row', name: 'Тяга сидя', equipment: 'Блок', primaryMuscle: 'Спина', loadMode: 'external', measureType: 'reps' };
  f.server.systemExercises = [definition];
  f.server.customExercises = [{ ...definition, id: crypto.randomUUID(), name: 'Личное упражнение' }];
  await f.open().load();
  f.disconnect();
  const data = await f.open().load();
  assert.deepEqual(data.systemExercises, [definition]);
  assert.deepEqual(data.customExercises, []);
  assert.doesNotMatch([...f.values.values()].join(), /Личное упражнение/);
  await assert.rejects(f.open('b').load(), { code: 'REPPY_NETWORK' });
  f.reconnect();
  f.server.systemExercises = [];
  await f.open().load();
  f.disconnect();
  assert.deepEqual((await f.open().load()).systemExercises, []);
});

test('a full catalog cannot displace pending workouts from limited offline storage', async () => {
  const f = fixture();
  f.server.systemExercises = [{ id: 'large', name: 'Тяга', equipment: 'Блок', loadMode: 'external', measureType: 'reps' }];
  const save = f.storage.setItem;
  f.storage.setItem = (key, value) => {
    if (JSON.parse(value).state.systemExercises) throw new DOMException('Full', 'QuotaExceededError');
    save(key, value);
  };
  const edited = await edit(f);
  const data = await f.open().load();
  assert.equal(data.systemExercises, undefined);
  assert.deepEqual(data.sessions[0].results, edited.results);
});

test('restart offline restores added sets, isolates the account and syncs once without starting or completing a session', async () => {
  const f = fixture();
  const draft = await edit(f);
  assert.doesNotMatch([...f.values.values()].join(), /sensitive|medical|paymentMethod|lessonDelta/);
  assert.equal(readRecovery(f.storage, 'b'), null);
  await assert.rejects(f.open('b').load(), { code: 'REPPY_NETWORK' });
  const reopened = f.open();
  const data = await reopened.load();
  assert.equal(data.sessions.length, 1);
  assert.equal(data.sessions[0].results[0].actualReps, 52);
  assert.equal(data.sessions[0].results.length, draft.results.length);
  await assert.rejects(reopened.execute(f.progress, data), { code: 'REPPY_NETWORK' });
  f.reconnect();
  await reopened.execute(f.progress, data);
  assert.deepEqual(f.writes, [f.progress]);
  assert.deepEqual(readRecovery(f.storage, 'a').pending, []);
  assert.equal((await f.open().load()).sessions.find(s => s.id === draft.id).results[0].actualReps, 52);
});

for (const reason of ['completed', 'divergent', 'deleted']) test('offline recovery never replaces a ' + reason + ' session', async () => {
  const f = fixture();
  await edit(f);
  if (reason === 'completed') f.started.completedAt = new Date().toISOString();
  if (reason === 'divergent') f.started.results[0].actualReps = 97;
  if (reason === 'deleted') f.server.sessions.pop();
  f.reconnect();
  const reopened = f.open();
  const restored = await reopened.load();
  await assert.rejects(reopened.execute(f.progress, restored), { code: 'REPPY_CONFLICT' });
  assert.equal(f.writes.length, 0);
  assert.equal(readRecovery(f.storage, 'a').pending.length, 1);
  reopened.workoutRecovery.discard();
  f.disconnect();
  await assert.rejects(reopened.load());
  assert.equal(readRecovery(f.storage, 'a').pending.length, 1);
  f.reconnect();
  await reopened.load();
  assert.equal(readRecovery(f.storage, 'a')?.pending.length ?? 0, 0);
});

test('switching accounts while reconciling an offline snapshot does not submit the old edit', async () => {
  const f = fixture();
  await edit(f);
  const reopened = f.open();
  const data = await reopened.load();
  f.reconnect();
  let release;
  f.backend.load = () => new Promise(resolve => { release = resolve; });
  let current = true;
  const request = reopened.execute(f.progress, data, { accept: () => current });
  current = false;
  release(f.server);
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(f.writes.length, 0);
  assert.equal(readRecovery(f.storage, 'a').pending.length, 1);
});

test('lost acknowledgement with identical results is recovered without a second write', async () => {
  const f = fixture();
  const session = await edit(f);
  f.server.sessions = [{ ...session, revision: 3, results: [...session.results].reverse() }];
  f.reconnect();
  const reopened = f.open();
  await reopened.execute(f.progress, await reopened.load());
  assert.equal(f.writes.length, 0);
  assert.equal(readRecovery(f.storage, 'a').pending.length, 0);
});

test('a late response does not erase a newer edit in another tab', async () => {
  const f = fixture();
  await edit(f);
  const first = f.open(), second = f.open();
  const a = await first.load(), b = await second.load();
  const later = structuredClone(b.sessions[0]);
  later.results[0].actualReps = 71;
  second.workoutRecovery.stage(later, b);
  f.reconnect();
  await first.execute(f.progress, a);
  assert.equal(readRecovery(f.storage, 'a').pending[0].results[0].actualReps, 71);
});

test('a concurrent initial read cannot acknowledge an edit made while it was awaiting the network', async () => {
  const f = fixture();
  const first = f.open(), second = f.open();
  const initial = await first.load();
  const loading = second.load();
  const draft = structuredClone(f.started);
  draft.results[0].actualReps = 37;
  first.workoutRecovery.stage(draft, initial);
  await loading;
  assert.equal(second.workoutRecovery.unavailable, true);
  assert.equal(readRecovery(f.storage, 'a').pending[0].results[0].actualReps, 37);
  f.disconnect();
  assert.equal((await f.open().load()).sessions[0].results[0].actualReps, 37);
});
