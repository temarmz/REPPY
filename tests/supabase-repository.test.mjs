import assert from 'node:assert/strict';
import test from 'node:test';
import { createSupabaseRepository } from '../app/supabase-repository.ts';
import { createWorkoutSession, updateSessionWorkout, workoutForRepeat } from '../app/reppy-data.ts';
import { collectExerciseProgress } from '../app/exercise-progress.ts';
import { exerciseMetadata } from '../app/workout-display.ts';
import { createPersistenceQueue } from '../app/persistence-queue.ts';

function assignedWorkoutClient({ active = false } = {}) {
  const studentId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const trainerId = crypto.randomUUID();
  const relationshipId = crypto.randomUUID();
  const assignmentId = crypto.randomUUID();
  const definitionId = crypto.randomUUID();
  const instanceId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const workout = {
    id: crypto.randomUUID(), name: 'Тренировка', updatedAt: new Date().toISOString(),
    exercises: [{ id: instanceId, exerciseId: definitionId, name: 'Упражнение тренера',
      loadMode: 'external', measureType: 'reps', plannedSets: [
        { targetReps: 10, targetWeight: 40 }, { targetReps: 8, targetWeight: 45 }, { targetReps: 6, targetWeight: 50 },
      ] }],
  };
  const tables = {
    students: [{ id: studentId, account_id: accountId, name: 'Ученик' }],
    trainer_student_relationships: [{ id: relationshipId, trainer_id: trainerId, student_id: studentId, status: 'active', color: 'lime' }],
    assignments: [{ id: assignmentId, relationship_id: relationshipId, assigned_at: new Date().toISOString(),
      scheduled_for: '2026-10-07', format: 'online', status: 'assigned', revision: 1, workout_snapshot: workout }],
    workout_sessions: active ? [{ id: sessionId, assignment_id: assignmentId, recorded_by_role: 'student',
      revision: 1, started_at: new Date().toISOString(), workout_snapshot: workout }] : [],
    // RLS hides the trainer's private definition. Only its assigned snapshot is visible.
    exercise_definitions: [], set_results: [], subscription_entries: [],
  };
  const calls = [];
  const client = {
    from(table) {
      return {
        select: () => Object.assign(Promise.resolve({ data: tables[table], error: null }), { eq: () => table === 'workout_sessions'
          ? { single: async () => ({ data: tables[table][0], error: null }) }
          : Promise.resolve({ data: tables[table], error: null }) }),
        insert: async () => { throw new Error(`Unexpected insert into ${table}`); },
      };
    },
    rpc: async (name, payload) => {
      calls.push({ name, payload });
      if (name === 'start_workout_session_with_id') {
        tables.set_results = workout.exercises.flatMap(exercise => exercise.plannedSets.map((plan, index) => ({
          exercise_instance_id: exercise.id, set_number: index + 1, actual_reps: plan.targetReps, actual_weight: plan.targetWeight, completed: false,
        })));
        const session = { id: payload.p_session_id, revision: 1, workout_snapshot: workout };
        tables.workout_sessions.push(session);
        return { data: session, error: null };
      }
      return { data: { id: payload.p_session_id, revision: calls.length + 1 }, error: null };
    },
    functions: { invoke: async () => ({ error: null }) },
  };
  return { client, tables, repository: createSupabaseRepository(client, { id: accountId, role: 'student' }), calls, definitionId, instanceId };
}

test('архив скрыт при выборе, но обе роли видят прежний результат, а повтор сохраняет исходные UUID', async () => {
  const { tables, client, repository: student, definitionId, instanceId } = assignedWorkoutClient({ active: true });
  const trainerId = tables.trainer_student_relationships[0].trainer_id;
  const trainer = createSupabaseRepository(client, { id: trainerId, role: 'trainer' });
  client.rpc = async () => ({ data: [], error: null });
  const completed = tables.workout_sessions[0];
  completed.completed_at = '2026-10-07T10:00:00Z';
  tables.assignments[0].status = 'completed';
  tables.set_results.push({ session_id: completed.id, exercise_instance_id: instanceId, set_number: 1,
    actual_reps: 9, actual_weight: 42.5, completed: true });
  const original = { id: definitionId, slug: 'bench-press', owner_id: null, archived_at: null,
    name: 'Переименованный жим', primary_muscle: 'Грудь', muscle_groups: ['Грудь'], equipment: 'Штанга',
    measure_type: 'reps', load_mode: 'external' };
  tables.exercise_definitions.push(original);
  const progress = data => collectExerciseProgress(data.sessions, data.students[0].id)[0];
  const before = progress(await student.load());
  original.archived_at = '2026-12-13T10:00:00Z';
  assert.deepEqual((await trainer.load()).systemExercises, []);
  const current = { ...original, id: crypto.randomUUID(), slug: 'new-hold', name: 'Удержание',
    equipment: 'Свой вес', measure_type: 'duration', load_mode: 'bodyweight', archived_at: null };
  const personal = { ...original, id: crypto.randomUUID(), owner_id: trainerId, slug: null, archived_at: null };
  tables.exercise_definitions.push(current, personal,
    { ...personal, id: crypto.randomUUID(), archived_at: original.archived_at },
    { ...personal, id: crypto.randomUUID(), owner_id: crypto.randomUUID() });
  const data = await trainer.load();
  for (const state of [data, await student.load()]) {
    assert.deepEqual(state.systemExercises, [{ id: current.slug, name: current.name, equipment: current.equipment,
      primaryMuscle: 'Грудь', muscleGroups: ['Грудь'], measureType: 'duration', loadMode: 'bodyweight' }]);
    assert.deepEqual(state.customExercises.map(item => item.id), state.role === 'trainer' ? [personal.id] : []);
    assert.equal(progress(state).key, before.key);
    assert.equal(progress(state).exercise.name, 'Упражнение тренера');
    assert.equal(progress(state).entries[0].blocks[0].sets[0].result.actualWeight, 42.5);
  }
  const source = data.assignments[0];
  const repeated = workoutForRepeat(data, source);
  assert.deepEqual(repeated.exercises[0].plannedSets[0], { targetReps: 9, targetWeight: 42.5 });
  for (const item of [...data.systemExercises, ...data.customExercises]) {
    repeated.exercises.push({ ...item, id: crypto.randomUUID(), exerciseId: item.id, plannedSets: [] });
  }
  assert.equal(exerciseMetadata(repeated.exercises[1]), 'Грудь · Свой вес');
  assert.match(exerciseMetadata(repeated.exercises[2]), /Пользовательское упражнение/);
  const readTable = client.from;
  client.from = table => ({ ...readTable(table), upsert: async row => {
    assert.equal(table, 'assignments');
    assert.deepEqual(row.workout_snapshot.exercises.map(item => item.exerciseId), [definitionId, current.id, personal.id]);
    tables.assignments.push(row);
    return { error: null };
  } });
  const assignment = { ...source, id: crypto.randomUUID(), repeatedFromAssignmentId: source.id, workoutSnapshot: repeated };
  await trainer.execute({ type: 'assignment.create', assignment }, data);
  for (const state of [await trainer.load(), await student.load()]) {
    const saved = state.assignments.find(item => item.id === assignment.id).workoutSnapshot;
    assert.deepEqual(saved.exercises.map(item => item.exerciseId), [original.slug, current.slug, personal.id]);
    assert.equal(saved.exercises[0].name, 'Упражнение тренера');
    assert.equal(progress(state).key, before.key);
  }
});

for (const outcome of ['confirmed', 'unchanged', 'another-request', 'stale', 'unavailable']) {
  test(`повтор переноса после потери ответа сверяет исходную ревизию и дату: ${outcome}`, async () => {
    const { tables, client, repository } = assignedWorkoutClient();
    const row = tables.assignments[0];
    Object.assign(row, { format: 'in-person', scheduled_time: '10:00:00', revision: 7 });
    tables.trainer_student_relationships[0].timezone = 'Asia/Krasnoyarsk';
    const state = await repository.load();
    const assignment = state.assignments[0];
    assert.equal(assignment.timezone, 'Asia/Krasnoyarsk');
    assert.equal(assignment.revision, row.revision);
    assignment.rescheduleRequest = { scheduledFor: '2027-01-03', scheduledTime: '15:40', requestedAt: '2026-10-07T10:00:00Z' };
    const save = () => repository.execute({ type: 'assignment.update', assignment }, state);
    let writes = 0;
    client.rpc = async (name, payload) => {
      writes++;
      assert.equal(name, 'request_assignment_reschedule');
      assert.deepEqual(payload, { p_assignment_id: row.id, p_scheduled_for: '2027-01-03', p_scheduled_time: '15:40', p_expected_revision: 7 });
      if (writes === 1) return { error: { message: 'Failed to fetch' } };
      return { data: { revision: 8 } };
    };
    await assert.rejects(save(), { code: 'REPPY_NETWORK' });
    if (outcome !== 'unchanged') row.revision++;
    if (outcome === 'confirmed' || outcome === 'another-request') Object.assign(row, {
      reschedule_scheduled_for: '2027-01-03', reschedule_scheduled_time: outcome === 'confirmed' ? '15:40:00' : '15:30:00',
      reschedule_requested_at: '2026-10-07T10:00:01Z',
    });
    client.from = table => ({ select: () => ({ eq: (key, id) => ({ maybeSingle: async () => {
      assert.deepEqual([table, key, id], ['assignments', 'id', row.id]);
      return { data: outcome === 'unavailable' ? null : row };
    } }) }) });
    if (outcome === 'confirmed' || outcome === 'unchanged') await save();
    else await assert.rejects(save(), { code: 'REPPY_CONFLICT' });
    assert.equal(writes, outcome === 'unchanged' ? 2 : 1);
  });
}

test('перенос не использует более новую ревизию после обновления экрана', async () => {
  const { tables, client, repository } = assignedWorkoutClient();
  const row = tables.assignments[0];
  Object.assign(row, { format: 'in-person', scheduled_time: '10:00:00' });
  const state = await repository.load();
  const assignment = state.assignments[0];
  assignment.rescheduleRequest = { scheduledFor: '2027-01-03', scheduledTime: '15:40', requestedAt: '2026-10-07T10:00:00Z' };
  row.revision++;
  await repository.load();
  client.rpc = () => assert.fail('устаревшее предложение не должно уходить на сервер');
  await assert.rejects(repository.execute({ type: 'assignment.update', assignment }, state), { code: 'REPPY_CONFLICT' });
});

test('ученик запускает тренировку с личным упражнением тренера, сохраняя исходные UUID', async () => {
  const { repository, calls, definitionId, instanceId } = assignedWorkoutClient();
  const data = await repository.load();
  const assignment = data.assignments[0];
  const session = createWorkoutSession(assignment, assignment.workoutSnapshot, 'student');
  assert.match(session.id, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/);
  data.sessions.push(session);
  await repository.execute({ type: 'session.start', session }, data);
  assert.equal(calls.length, 1, 'start does not resave default results over another participant');
  assert.equal(calls[0].name, 'start_workout_session_with_id');
  assert.equal(session.workoutSnapshot.exercises[0].exerciseId, definitionId);
  assert.equal(session.workoutSnapshot.exercises[0].id, instanceId);
});

for (const changedElsewhere of [false, true]) {
  test(`потерянный ответ сохранения: ${changedElsewhere ? 'чужие изменения защищены' : 'принятая запись не повторяется'}`, async () => {
    const { client, tables, repository } = assignedWorkoutClient({ active: true });
    const data = await repository.load();
    const session = data.sessions[0];
    session.workoutSnapshot.name = 'Local name';
    let writes = 0;
    client.rpc = async (_, payload) => {
      writes++;
      tables.workout_sessions[0].revision = 2;
      tables.workout_sessions[0].workout_snapshot = structuredClone(payload.p_workout_snapshot);
      if (changedElsewhere) tables.workout_sessions[0].workout_snapshot.name = 'Изменено тренером';
      tables.set_results = payload.p_results.map((row) => ({ exercise_instance_id: row.exerciseInstanceId,
        set_number: row.setNumber, actual_reps: row.actualReps, actual_weight: row.actualWeight, completed: row.completed }));
      return { data: null, error: { message: 'TypeError: Failed to fetch' } };
    };
    await assert.rejects(repository.execute({ type: 'session.progress', sessionId: session.id }, data), { code: 'REPPY_NETWORK' });
    client.from = (table) => ({ select: () => ({ eq: () => table === 'workout_sessions'
      ? { single: async () => ({ data: tables[table][0], error: null }) }
      : Promise.resolve({ data: tables[table], error: null }) }) });
    const retry = repository.execute({ type: 'session.progress', sessionId: session.id }, data);
    if (changedElsewhere) await assert.rejects(retry, { code: 'REPPY_CONFLICT' });
    else await retry;
    assert.equal(writes, 1);
  });
}

test('загрузка, перекрытая локальной правкой, не подменяет её базовую ревизию', async () => {
  const { client, tables, repository } = assignedWorkoutClient({ active: true });
  const data = await repository.load();
  tables.workout_sessions[0].revision = 2; // A real update from the trainer.
  tables.workout_sessions[0].workout_snapshot.name = 'Remote';
  data.sessions[0].workoutSnapshot.name = 'Local';
  await repository.load({ accept: () => false });
  client.from = table => ({ select: () => ({ eq: () => table === 'workout_sessions'
    ? { single: async () => ({ data: tables[table][0], error: null }) }
    : Promise.resolve({ data: tables[table], error: null }) }) });
  client.rpc = async (_, payload) => {
    assert.equal(payload.p_expected_revision, 1);
    return { data: null, error: { code: '40001', message: 'Session revision conflict' } };
  };
  await assert.rejects(repository.execute({ type: 'session.progress', sessionId: data.sessions[0].id }, data), { code: 'REPPY_CONFLICT' });
});

test('после потерянного ответа и конфликта принятая загрузка разрешает новые правки', async () => {
  const { client, tables, repository } = assignedWorkoutClient({ active: true });
  const data = await repository.load();
  const sessionId = data.sessions[0].id;
  data.sessions[0].workoutSnapshot.name = 'Local pending name';
  client.rpc = async () => ({ data: null, error: { message: 'Failed to fetch' } });
  await assert.rejects(repository.execute({ type: 'session.progress', sessionId }, data), { code: 'REPPY_NETWORK' });
  tables.workout_sessions[0].revision = 2;
  tables.workout_sessions[0].workout_snapshot.name = 'Изменено тренером';
  // Support both full loads and reconciliation queries.
  client.from = (table) => ({ select: () => Object.assign(Promise.resolve({ data: tables[table], error: null }), {
    eq: () => table === 'workout_sessions'
      ? { single: async () => ({ data: tables[table][0], error: null }) }
      : Promise.resolve({ data: tables[table], error: null }),
  }) });
  await repository.load({ accept: () => false });
  await assert.rejects(repository.execute({ type: 'session.progress', sessionId }, data), { code: 'REPPY_CONFLICT' });
  const refreshed = await repository.load();
  refreshed.sessions[0].workoutSnapshot.name = 'Новая правка ученика';
  let writes = 0;
  client.rpc = async (_, payload) => {
    writes++;
    assert.equal(payload.p_expected_revision, 2);
    assert.equal(payload.p_workout_snapshot.name, 'Новая правка ученика');
    return { data: { revision: 3 }, error: null };
  };
  await repository.execute({ type: 'session.progress', sessionId }, refreshed);
  assert.equal(writes, 1);
});

test('ученик сохраняет дробный вес и пустой добавленный подход без записи в библиотеку', async () => {
  const { repository, calls, definitionId } = assignedWorkoutClient({ active: true });
  const data = await repository.load();
  const previous = data.sessions[0];
  const snapshot = structuredClone(previous.workoutSnapshot);
  // A session left without results must grow from the displayed zero, not its old plan.
  snapshot.exercises[0].plannedSets = [{ targetReps: 0, targetWeight: 0 }];
  const session = updateSessionWorkout(previous, snapshot);
  assert.equal(session.results.length, 1);
  assert.equal(session.results[0].actualReps, 0);
  assert.equal(session.results[0].actualWeight, 0);
  session.results[0].actualWeight = 2.5;
  session.results[0].actualReps = 8;
  data.sessions[0] = session;
  await repository.execute({ type: 'session.progress', sessionId: session.id }, data);
  assert.equal(calls[0].payload.p_workout_snapshot.exercises[0].exerciseId, definitionId);
  assert.equal(calls[0].payload.p_results.length, 1);
  assert.equal(calls[0].payload.p_results[0].actualWeight, 2.5);
});

for (const delivery of ['pending', 'rejected', 'error']) {
  test(`committed workout releases the persistence queue when Telegram delivery is ${delivery}`, async (t) => {
    const { client, repository, calls } = assignedWorkoutClient({ active: true });
    const data = await repository.load();
    t.mock.method(console, 'warn', () => {});
    let finishDelivery;
    const pendingDelivery = new Promise((resolve) => { finishDelivery = resolve; });
    let deliveries = 0;
    client.functions.invoke = async () => {
      deliveries++;
      if (delivery === 'pending') return pendingDelivery;
      if (delivery === 'rejected') throw new Error('Notification transport disconnected');
      return { error: new Error('Notification service unavailable') };
    };
    const phases = [];
    const queue = createPersistenceQueue(repository, (phase) => phases.push(phase));
    try {
      const sessionId = data.sessions[0].id;
      queue.enqueue({ type: 'session.complete', sessionId, chargeSubscription: true }, data);
      queue.enqueue({ type: 'session.feedback', sessionId, comment: 'Saved after completion' }, data);
      await new Promise(setImmediate);
      assert.deepEqual(calls.map((call) => call.name), ['complete_workout_session', 'save_session_feedback']);
      assert.equal(deliveries, 1);
      assert.equal(queue.pendingCount, 0);
      assert.equal(phases.includes('error'), false);
      assert.equal(phases.at(-1), 'idle');
    } finally {
      finishDelivery({ error: null });
      queue.dispose();
    }
  });
}

test('a failed workout write still blocks the queue and does not trigger Telegram delivery', async (t) => {
  const { client, repository } = assignedWorkoutClient({ active: true });
  const data = await repository.load();
  let deliveries = 0;
  client.functions.invoke = async () => { deliveries++; return { error: null }; };
  client.rpc = async () => ({ data: null, error: { message: 'Permission denied' } });
  const phases = [];
  const queue = createPersistenceQueue(repository, (phase) => phases.push(phase));
  t.after(() => queue.dispose());
  queue.enqueue({ type: 'session.complete', sessionId: data.sessions[0].id, chargeSubscription: true }, data);
  await new Promise(setImmediate);
  assert.equal(queue.pendingCount, 1);
  assert.equal(phases.at(-1), 'error');
  assert.equal(deliveries, 0);
});

test('Realtime refreshes missed updates on initial subscription and reconnect, then stops after disposal', async () => {
  const { client, tables, repository } = assignedWorkoutClient();
  const initial = await repository.load();
  let statusChanged;
  let databaseChanged;
  let removed = false;
  const channel = {
    on(_event, _filter, callback) { databaseChanged = callback; return this; },
    subscribe(callback) { statusChanged = callback; return this; },
  };
  client.channel = () => channel;
  client.realtime = { setAuth: async () => {} };
  client.removeChannel = async (removedChannel) => { assert.equal(removedChannel, channel); removed = true; };
  const refreshes = [];
  const stop = repository.subscribe(() => { refreshes.push(repository.load()); });
  try {
    await new Promise(setImmediate);
    // Changes between the initial load and subscribing have no database event to replay.
    tables.assignments[0].scheduled_for = '2026-10-08';
    statusChanged?.('SUBSCRIBED');
    assert.equal(refreshes.length, 1);
    assert.equal((await refreshes[0]).assignments[0].scheduledFor, '2026-10-08');
    assert.equal(initial.assignments[0].scheduledFor, '2026-10-07');
    statusChanged('CHANNEL_ERROR');
    assert.equal(refreshes.length, 1);
    tables.assignments[0].scheduled_for = '2026-10-09';
    statusChanged('SUBSCRIBED');
    assert.equal(refreshes.length, 2);
    assert.equal((await refreshes[1]).assignments[0].scheduledFor, '2026-10-09');
    databaseChanged();
    assert.equal(refreshes.length, 3);
    await refreshes[2];
    stop();
    assert.equal(removed, true);
    statusChanged('SUBSCRIBED');
    databaseChanged();
    assert.equal(refreshes.length, 3);
  } finally {
    if (!removed) stop();
  }
});

test('disposing while Realtime auth is pending prevents the old account from subscribing', async () => {
  const { client, repository } = assignedWorkoutClient();
  let finishAuth;
  let subscriptions = 0;
  const channel = { on() { return this; }, subscribe() { subscriptions++; return this; } };
  client.channel = () => channel;
  client.realtime = { setAuth: () => new Promise((resolve) => { finishAuth = resolve; }) };
  client.removeChannel = async () => {};
  const stop = repository.subscribe(() => assert.fail('Disposed account received an update'));
  stop();
  finishAuth();
  await new Promise(setImmediate);
  assert.equal(subscriptions, 0);
});

for (const committed of [false, true]) {
  test(`retry ensures a custom exercise exists after a ${committed ? 'lost response' : 'failed insert'}`, async () => {
    const { client, tables } = assignedWorkoutClient();
    const trainerId = tables.trainer_student_relationships[0].trainer_id;
    const repository = createSupabaseRepository(client, { id: trainerId, role: 'trainer' });
    client.rpc = async () => ({ data: [], error: null });
    const data = await repository.load();
    const assignment = structuredClone(data.assignments[0]);
    assignment.id = 'new-assignment';
    assignment.workoutSnapshot.exercises[0].exerciseId = 'new-custom-exercise';
    const definitions = new Map();
    const ids = [];
    let attempts = 0;
    let assigned = false;
    client.from = (table) => {
      if (table === 'exercise_definitions') {
        const write = async (rows, options) => {
          rows = Array.isArray(rows) ? rows : [rows];
          ids.push(rows[0].id);
          attempts++;
          if (attempts === 1) {
            if (committed) rows.forEach((row) => definitions.set(row.id, row));
            return { error: { message: 'Failed to fetch' } };
          }
          if (!options?.ignoreDuplicates && rows.some((row) => definitions.has(row.id))) {
            return { error: { code: '23505', message: 'duplicate key' } };
          }
          rows.forEach((row) => { if (!definitions.has(row.id)) definitions.set(row.id, row); });
          return { error: null };
        };
        return { insert: write, upsert: write };
      }
      assert.equal(table, 'assignments');
      return { upsert: async (row) => {
        assert.ok(definitions.has(row.workout_snapshot.exercises[0].exerciseId), 'assignment references an unsaved definition');
        assigned = true;
        return { error: null };
      } };
    };
    await assert.rejects(repository.execute({ type: 'assignment.create', assignment }, data), { code: 'REPPY_NETWORK' });
    await repository.execute({ type: 'assignment.create', assignment }, data);
    assert.equal(attempts, 2);
    assert.equal(ids[0], ids[1]);
    assert.equal(definitions.size, 1);
    assert.equal(assigned, true);
  });
}

test('retrying a committed custom library creation releases the queue without overwriting later edits', async (t) => {
  const { client, tables } = assignedWorkoutClient();
  const repository = createSupabaseRepository(client, { id: tables.trainer_student_relationships[0].trainer_id, role: 'trainer' });
  const definition = { id: 'custom-local', name: 'Original', equipment: 'Другое', measureType: 'reps', loadMode: 'external' };
  let stored;
  let attempts = 0;
  client.from = (table) => {
    assert.equal(table, 'exercise_definitions');
    const write = async (row, options) => {
      attempts++;
      if (attempts === 1) {
        stored = { ...row, name: 'Edited on another device' };
        return { error: { message: 'Failed to fetch' } };
      }
      assert.equal(row.id, stored.id);
      if (!options?.ignoreDuplicates) return { error: { code: '23505', message: 'duplicate key' } };
      return { error: null };
    };
    return { insert: write, upsert: write };
  };
  const phases = [];
  const queue = createPersistenceQueue(repository, (phase) => phases.push(phase));
  t.after(() => queue.dispose());
  queue.enqueue({ type: 'exercise-definition.create', definition }, {});
  await new Promise(setImmediate);
  assert.equal(queue.pendingCount, 1);
  assert.equal(phases.at(-1), 'error');
  queue.retry();
  await new Promise(setImmediate);
  assert.equal(queue.pendingCount, 0);
  assert.equal(phases.at(-1), 'idle');
  assert.equal(stored.name, 'Edited on another device');
});

for (const kind of ['assignment', 'payment']) {
  test(`retrying a committed ${kind} does not block the queue or overwrite the existing record`, async (t) => {
    const { client, tables } = assignedWorkoutClient();
    client.rpc = async () => ({ data: [], error: null });
    const repository = createSupabaseRepository(client, { id: tables.trainer_student_relationships[0].trainer_id, role: 'trainer' });
    const data = await repository.load();
    const assignment = { ...data.assignments[0], id: 'new-local-assignment' };
    const entry = { id: 'new-local-payment', studentId: data.students[0].id, kind: 'payment',
      lessonDelta: 4, occurredAt: new Date().toISOString(), amountRub: 1000, paymentMethod: 'cash' };
    const command = kind === 'assignment' ? { type: 'assignment.create', assignment } : { type: 'subscription.payment.create', entry };
    let stored;
    let attempts = 0;
    client.from = (table) => {
      assert.equal(table, kind === 'assignment' ? 'assignments' : 'subscription_entries');
      const write = async (row, options) => {
        attempts++;
        if (attempts === 1) {
          stored = { ...row, revision: 2, comment: 'Updated on another device' };
          return { error: { message: 'Failed to fetch' } };
        }
        assert.equal(row.id, stored.id);
        if (!options?.ignoreDuplicates) return { error: { code: '23505', message: 'duplicate key' } };
        return { error: null };
      };
      return { insert: write, upsert: write };
    };
    const queue = createPersistenceQueue(repository, () => {});
    t.after(() => queue.dispose());
    queue.enqueue(command, data);
    await new Promise(setImmediate);
    assert.equal(queue.pendingCount, 1);
    queue.retry();
    await new Promise(setImmediate);
    assert.equal(queue.pendingCount, 0);
    assert.equal(attempts, 2);
    assert.equal(stored.revision, 2);
    assert.equal(stored.comment, 'Updated on another device');
  });
}

test('удаление приглашения отправляет атомарную серверную команду и сохраняет конфликт принятия', async () => {
  const { client, tables } = assignedWorkoutClient();
  const trainerId = tables.trainer_student_relationships[0].trainer_id;
  const repository = createSupabaseRepository(client, { id: trainerId, role: 'trainer' });
  client.rpc = async () => ({ data: [], error: null });
  const data = await repository.load();
  const studentId = tables.students[0].id;
  let payload;
  client.rpc = async (name, values) => { payload = { name, values }; return { data: null, error: null }; };
  await repository.execute({ type: 'student.invitation.delete', studentId }, data);
  assert.deepEqual(payload, { name: 'delete_pending_student', values: { p_student_id: studentId } });
  client.rpc = async () => ({ error: { code: '40001', message: 'Student already accepted invitation' } });
  await assert.rejects(repository.execute({ type: 'student.invitation.delete', studentId }, data), { code: 'REPPY_CONFLICT' });
});

function concurrentProgressFixture() {
  const f = assignedWorkoutClient({ active: true });
  const sessionID = f.tables.workout_sessions[0].id;
  const row = f.tables.workout_sessions[0];
  f.tables.set_results = row.workout_snapshot.exercises[0].plannedSets.map((plan, index) => ({
    session_id: sessionID, exercise_instance_id: f.instanceId, set_number: index + 1,
    actual_reps: plan.targetReps, actual_weight: plan.targetWeight, completed: false,
  }));
  f.client.from = table => ({ select: () => Object.assign(Promise.resolve({ data: structuredClone(f.tables[table]), error: null }), {
    eq: () => table === 'workout_sessions'
      ? { single: async () => ({ data: structuredClone(row), error: null }) }
      : Promise.resolve({ data: structuredClone(f.tables[table]), error: null }),
  }) });
  f.client.rpc = async (name, payload) => {
    f.calls.push({ name, payload });
    if (payload.p_expected_revision !== row.revision) return { data: null, error: { code: '40001', message: 'Session revision conflict' } };
    row.revision++;
    row.workout_snapshot = structuredClone(payload.p_workout_snapshot);
    f.tables.set_results = payload.p_results.map(result => ({ session_id: sessionID,
      exercise_instance_id: result.exerciseInstanceId, set_number: result.setNumber,
      actual_reps: result.actualReps, actual_weight: result.actualWeight, completed: result.completed }));
    return { data: structuredClone(row), error: null };
  };
  return { ...f, row };
}

for (const lostResponse of [false, true]) {
  for (const change of ['identical', 'results', 'workout', 'completedAt', 'active-to-completed', 'completed-to-active']) {
    test(`completed correction reconciles only the same history: ${change}, lost response: ${lostResponse}`, async () => {
      const f = concurrentProgressFixture();
      const completedAt = '2026-10-07T17:25:00Z';
      if (change !== 'active-to-completed') f.row.completed_at = completedAt;
      f.tables.set_results[0].completed = true;
      const data = await f.repository.load();
      const session = data.sessions[0];
      session.results[0].actualReps = 15;
      const save = () => f.repository.execute({ type: 'session.progress', sessionId: session.id }, data);
      let writes = 0;
      f.client.rpc = async (_, payload) => {
        writes++;
        assert.equal(payload.p_expected_revision, 1);
        f.row.revision++;
        f.row.workout_snapshot = structuredClone(payload.p_workout_snapshot);
        f.tables.set_results[0].actual_reps = change === 'results' ? 13 : 15;
        if (change === 'workout') f.row.workout_snapshot.name = 'С другого устройства';
        f.row.completed_at = change === 'completedAt' ? '2026-10-07T18:00:00Z'
          : change === 'completed-to-active' ? null : completedAt;
        f.tables.set_results.reverse();
        return { data: null, error: lostResponse ? { message: 'Failed to fetch' } : { code: 'PT409', message: 'Revision conflict' } };
      };
      if (lostResponse) await assert.rejects(save(), { code: 'REPPY_NETWORK' });
      if (change === 'identical') {
        await save();
        const reopened = (await f.repository.load()).sessions[0];
        assert.equal(reopened.completedAt, completedAt);
        assert.equal(reopened.results[0].actualReps, 15);
        assert.equal(reopened.results[0].completed, true);
      } else {
        await assert.rejects(save(), { code: 'REPPY_CONFLICT' });
      }
      assert.equal(writes, 1);
    });
  }
}

for (const localNote of [true, false]) {
  test(`concurrent coach note and student sets merge, local note: ${localNote}`, async () => {
    const f = concurrentProgressFixture();
    const data = await f.repository.load();
    const session = data.sessions[0];
    if (localNote) session.workoutSnapshot.exercises[0].coachNote = 'Keep your back straight';
    else { session.results[0].completed = true; session.results[1].completed = true; }
    f.row.revision++;
    if (localNote) { f.tables.set_results[0].completed = true; f.tables.set_results[1].completed = true; }
    else f.row.workout_snapshot.exercises[0].coachNote = 'Keep your back straight';
    await f.repository.execute({ type: 'session.progress', sessionId: session.id }, data);
    assert.equal(f.row.workout_snapshot.exercises[0].coachNote, 'Keep your back straight');
    assert.deepEqual(f.tables.set_results.map(r => r.completed), [true, true, false]);
    // A queued snapshot still lacks the remote edits. It must preserve them too.
    session.results[2].actualWeight = 55;
    await f.repository.execute({ type: 'session.progress', sessionId: session.id }, data);
    assert.equal(f.row.workout_snapshot.exercises[0].coachNote, 'Keep your back straight');
    assert.deepEqual(f.tables.set_results.map(r => r.completed), [true, true, false]);
    assert.equal(f.tables.set_results[2].actual_weight, 55);
  });
}

test('same-field conflict stops the queue with a recoverable error', async t => {
  const f = concurrentProgressFixture();
  const data = await f.repository.load();
  data.sessions[0].results[0].actualWeight = 60;
  f.tables.set_results[0].actual_weight = 70;
  f.row.revision++;
  const phases = [];
  const queue = createPersistenceQueue(f.repository, phase => phases.push(phase), { debounceMs: 0 });
  t.after(() => queue.dispose());
  queue.enqueue({ type: 'session.progress', sessionId: data.sessions[0].id }, data);
  queue.flush();
  await new Promise(setImmediate);
  assert.equal(phases.at(-1), 'error');
  assert.equal(queue.pendingCount, 1);
  assert.equal(f.tables.set_results[0].actual_weight, 70);
  assert.equal(f.calls.length, 1);
});

test('empty assignment fails before any repository write or session start', async () => {
  const f = assignedWorkoutClient();
  const data = await f.repository.load();
  const assignment = structuredClone(data.assignments[0]);
  assignment.workoutSnapshot.exercises = [];
  const trainer = createSupabaseRepository(f.client, { id: f.tables.trainer_student_relationships[0].trainer_id, role: 'trainer' });
  await assert.rejects(trainer.execute({ type: 'assignment.create', assignment }, data), /хотя бы одно/);
  const session = createWorkoutSession(assignment, assignment.workoutSnapshot, 'student');
  await assert.rejects(f.repository.execute({ type: 'session.start', session }, data), /хотя бы одно/);
  assert.equal(f.calls.length, 0);
});

test('student calendar excludes legacy empty assignments and empty active sessions', async () => {
  const f = assignedWorkoutClient({ active: true });
  f.tables.assignments[0].workout_snapshot = { name: 'Incomplete draft', exercises: [] };
  f.tables.workout_sessions[0].workout_snapshot = { name: 'Incomplete draft', exercises: [] };
  const data = await f.repository.load();
  assert.equal(data.assignments.length, 0);
  assert.equal(data.sessions.length, 0);
});

test('assignment UUID survives repository recreation after a lost creation response', async () => {
  const f = assignedWorkoutClient();
  f.client.rpc = async () => ({ data: [], error: null });
  const profile = { id: f.tables.trainer_student_relationships[0].trainer_id, role: 'trainer' };
  const first = createSupabaseRepository(f.client, profile);
  const initial = await first.load();
  const assignment = { ...initial.assignments[0], id: crypto.randomUUID() };
  let stored;
  let attempts = 0;
  const select = f.client.from.bind(f.client);
  f.client.from = table => table !== 'assignments' ? select(table) : { ...select(table), upsert: async (row, options) => {
    assert.equal(options.ignoreDuplicates, true);
    assert.equal(row.id, assignment.id);
    attempts++;
    stored ??= structuredClone(row);
    return { error: attempts === 1 ? { message: 'Failed to fetch' } : null };
  } };
  await assert.rejects(first.execute({ type: 'assignment.create', assignment }, initial), { code: 'REPPY_NETWORK' });
  const reopened = createSupabaseRepository(f.client, profile);
  const fresh = await reopened.load();
  await reopened.execute({ type: 'assignment.create', assignment }, fresh);
  assert.equal(stored.id, assignment.id);
  assert.equal(attempts, 2);
});

for (const committed of [true, false]) {
  test(`lost progress response and concurrent coach note merge: committed=${committed}`, async () => {
    const f = concurrentProgressFixture();
    const data = await f.repository.load();
    const session = data.sessions[0];
    session.results[0].completed = true;
    const save = f.client.rpc;
    let first = true;
    f.client.rpc = async (name, payload) => {
      if (!first) return save(name, payload);
      first = false;
      if (committed) await save(name, payload);
      f.row.workout_snapshot.exercises[0].coachNote = 'Concurrent note';
      f.row.revision++;
      return { data: null, error: { message: 'Failed to fetch' } };
    };
    await assert.rejects(f.repository.execute({ type: 'session.progress', sessionId: session.id }, data), { code: 'REPPY_NETWORK' });
    await f.repository.execute({ type: 'session.progress', sessionId: session.id }, data);
    assert.equal(f.row.workout_snapshot.exercises[0].coachNote, 'Concurrent note');
    assert.equal(f.tables.set_results[0].completed, true);
    session.results[1].completed = true;
    await f.repository.execute({ type: 'session.progress', sessionId: session.id }, data);
    assert.equal(f.row.workout_snapshot.exercises[0].coachNote, 'Concurrent note');
    assert.equal(f.tables.set_results[0].completed, true);
    assert.equal(f.tables.set_results[1].completed, true);
  });
}

test('repeated server conflicts are bounded and leave remote results unchanged', async () => {
  const f = concurrentProgressFixture();
  const data = await f.repository.load();
  data.sessions[0].results[0].completed = true;
  let writes = 0;
  f.client.rpc = async () => { writes++; return { data: null, error: { code: '40001', message: 'Session revision conflict' } }; };
  await assert.rejects(f.repository.execute({ type: 'session.progress', sessionId: data.sessions[0].id }, data), { code: 'REPPY_CONFLICT' });
  assert.equal(writes, 3);
  assert.equal(f.tables.set_results[0].completed, false);
});

test('joining a canonical session keeps existing results and targets later writes to its server ID', async () => {
  const f = concurrentProgressFixture();
  const data = await f.repository.load();
  const local = createWorkoutSession(data.assignments[0], data.assignments[0].workoutSnapshot, 'student');
  data.sessions.push(local);
  f.tables.set_results[0].completed = true;
  const save = f.client.rpc;
  f.client.rpc = async (name, payload) => {
    if (name === 'start_workout_session_with_id') return { data: structuredClone(f.row), error: null };
    assert.equal(payload.p_session_id, f.row.id);
    return save(name, payload);
  };
  await f.repository.execute({ type: 'session.start', session: local }, data);
  assert.equal(f.tables.set_results[0].completed, true);
  assert.equal(f.calls.length, 0, 'joining does not save defaults');
  local.results[1].completed = true;
  await f.repository.execute({ type: 'session.progress', sessionId: local.id }, data);
  assert.equal(f.tables.set_results[0].completed, true);
  assert.equal(f.tables.set_results[1].completed, true);
});

test('HTTP 409 revision conflicts merge without being treated as network retries', async () => {
  const f = concurrentProgressFixture();
  const data = await f.repository.load();
  data.sessions[0].results[0].completed = true;
  f.row.revision++;
  f.row.workout_snapshot.exercises[0].coachNote = 'Remote note';
  const save = f.client.rpc;
  f.client.rpc = async (name, payload) => payload.p_expected_revision !== f.row.revision
    ? { data: null, error: { code: 'PT409', message: 'Session revision conflict' } } : save(name, payload);
  await f.repository.execute({ type: 'session.progress', sessionId: data.sessions[0].id }, data);
  assert.equal(f.tables.set_results[0].completed, true);
  assert.equal(f.row.workout_snapshot.exercises[0].coachNote, 'Remote note');
});

// Simulate one iOS transaction landing between the two independent HTTP reads.
function onResultRead(f, update) {
  const from = f.client.from;
  let reads = 0;
  f.client.from = table => {
    if (table === 'set_results') update(++reads);
    return from(table);
  };
  return () => reads;
}

test('account reload retries a torn session and keeps the accepted iOS values on the next web save', async () => {
  const f = concurrentProgressFixture();
  const reads = onResultRead(f, count => {
    if (count !== 1) return;
    f.row.revision++;
    f.row.workout_snapshot.exercises[0].coachNote = 'iOS';
    f.tables.set_results[0].actual_weight = 37.5;
  });
  const data = await f.repository.load();
  assert.equal(reads(), 2);
  const session = data.sessions[0];
  assert.equal(session.workoutSnapshot.exercises[0].coachNote, 'iOS');
  assert.equal(session.results[0].actualWeight, 37.5);
  session.results[1].actualReps = 12;
  await f.repository.execute({ type: 'session.progress', sessionId: session.id }, data);
  assert.equal(f.calls[0].payload.p_expected_revision, 2);
  assert.equal(f.tables.set_results[0].actual_weight, 37.5);
  assert.equal(f.tables.set_results[1].actual_reps, 12);
});

test('a session archived during a read is not returned with stale results', async () => {
  const f = concurrentProgressFixture();
  const reads = onResultRead(f, () => {
    f.tables.workout_sessions = [];
    f.tables.set_results = [];
    f.tables.assignments = [];
  });
  const data = await f.repository.load();
  assert.equal(reads(), 2);
  assert.deepEqual(data.sessions, []);
  assert.deepEqual(data.assignments, []);
});

test('continued iOS edits stop a reload after three reads and preserve the original CAS base', async () => {
  const f = concurrentProgressFixture();
  const data = await f.repository.load();
  const reads = onResultRead(f, count => {
    if (count <= 3) {
      f.row.revision++;
      f.tables.set_results[0].actual_weight += 5;
    }
  });
  await assert.rejects(f.repository.load(), { code: 'REPPY_CONFLICT' });
  assert.equal(reads(), 3);
  assert.equal(f.calls.length, 0);
  data.sessions[0].results[0].actualWeight = 42;
  await assert.rejects(f.repository.execute({ type: 'session.progress', sessionId: f.row.id }, data), { code: 'REPPY_CONFLICT' });
  assert.equal(f.calls[0].payload.p_expected_revision, 1);
  assert.equal(f.tables.set_results[0].actual_weight, 55);
});

test('joining an active session rechecks the RPC revision before accepting its results', async () => {
  const f = concurrentProgressFixture();
  const data = await f.repository.load();
  const local = createWorkoutSession(data.assignments[0], data.assignments[0].workoutSnapshot, 'student');
  data.sessions = [local];
  const save = f.client.rpc;
  f.client.rpc = async (name, payload) => name === 'start_workout_session_with_id'
    ? { data: structuredClone(f.row), error: null } : save(name, payload);
  const reads = onResultRead(f, count => {
    if (count !== 1) return;
    f.row.revision++;
    f.row.workout_snapshot.exercises[0].coachNote = 'iOS';
    f.tables.set_results[0].actual_weight = 57.5;
  });
  await f.repository.execute({ type: 'session.start', session: local }, data);
  assert.equal(reads(), 2);
  local.results[1].actualReps = 12;
  await f.repository.execute({ type: 'session.progress', sessionId: local.id }, data);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].payload.p_expected_revision, 2);
  assert.equal(f.row.workout_snapshot.exercises[0].coachNote, 'iOS');
  assert.equal(f.tables.set_results[0].actual_weight, 57.5);
});
