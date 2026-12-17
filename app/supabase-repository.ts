import { recordPersistence } from './persistence-diagnostics.ts';
import { mergeProgress } from './merge-progress.ts';
import { validateAssignedWorkout } from './workout-validation.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  TRAINER_ID,
  exerciseMuscleGroups,
  exerciseLibrary,
  cloneWorkout,
  type Assignment,
  type DemoState,
  type ExerciseDefinition,
  type Role,
  type Student,
  type SubscriptionEntry,
  type Workout,
  type WorkoutExercise,
  type WorkoutSession,
} from './reppy-data.ts';
import type { ReppyCommand } from './reppy-commands';
import { ReppyConflictError, type ReppyRepository } from './reppy-repository.ts';
import { isTransientPersistenceError } from './persistence-queue.ts';

type AuthProfile = { id: string; role: Role };

type RelationshipRow = {
  id: string;
  timezone: string;
  trainer_id: string;
  student_id: string;
  status: Student['status'];
  color: Student['color'];
  updated_at: string;
};

type StudentRow = {
  id: string;
  account_id: string | null;
  name: string;
  phone: string | null;
  height_cm: number | string | null;
  weight_kg: number | string | null;
  gender: Student['gender'] | null;
  contraindications: string | null;
  updated_at: string;
};

type AssignmentRow = {
  id: string;
  timezone: string | null;
  relationship_id: string;
  assigned_at: string;
  scheduled_for: string;
  scheduled_time: string | null;
  format: Assignment['format'];
  status: Assignment['status'];
  workout_snapshot: Workout;
  repeated_from_assignment_id: string | null;
  reschedule_scheduled_for: string | null;
  reschedule_scheduled_time: string | null;
  reschedule_requested_at: string | null;
  revision: number;
};

type SessionRow = {
  id: string;
  assignment_id: string;
  workout_snapshot: Workout;
  recorded_by_role: Role;
  started_at: string;
  completed_at: string | null;
  mood: WorkoutSession['mood'] | null;
  comment: string | null;
  charge_status: WorkoutSession['subscriptionChargeStatus'] | null;
  auto_completed?: boolean;
  revision: number;
};

type ResultRow = {
  session_id: string;
  exercise_instance_id: string;
  set_number: number;
  actual_reps: number;
  actual_weight: number | string;
  completed: boolean;
};

type SubscriptionRow = {
  id: string;
  relationship_id: string;
  kind: SubscriptionEntry['kind'];
  lesson_delta: number;
  occurred_at: string;
  created_at: string;
  updated_at: string | null;
  amount_rub: number | string | null;
  payment_method: SubscriptionEntry['paymentMethod'] | null;
  comment: string | null;
  session_id: string | null;
  workout_name: string | null;
  revision: number;
};

type DefinitionRow = {
  id: string;
  slug: string | null;
  owner_id: string | null;
  name: string;
  primary_muscle: string;
  muscle_groups: string[];
  equipment: string;
  measure_type: ExerciseDefinition['measureType'];
  load_mode: ExerciseDefinition['loadMode'];
  archived_at: string | null;
};

const REALTIME_TABLES = [
  'students',
  'trainer_student_relationships',
  'exercise_definitions',
  'assignments',
  'workout_sessions',
  'set_results',
  'subscription_entries',
] as const;

function clone<T>(value: T): T {
  return structuredClone(value);
}

function numberOrUndefined(value: number | string | null) {
  if (value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function throwIfError(result: { error: { message: string; code?: string } | null }) {
  if (!result.error) return;
  if (result.error.code === '40001' || result.error.code === 'PT409' || /revision conflict/i.test(result.error.message)) {
    throw new ReppyConflictError('Тренировка уже изменена на другом устройстве.');
  }
  const code = /Сервер долго не отвечает/.test(result.error.message) ? 'REPPY_TIMEOUT'
    : isTransientPersistenceError(result.error) ? 'REPPY_NETWORK' : result.error.code;
  throw Object.assign(new Error(result.error.message), { code });
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value)
    .filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  return JSON.stringify(value);
}

// Match PostgreSQL numeric(..., 2), including decimal ties (toFixed uses
// binary rounding and would turn e.g. 75.255 into 75.25 instead of 75.26).
const databaseDecimal = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 2 });

function canonicalUpdateValues(values: Record<string, unknown>) {
  return canonicalJson(Object.fromEntries(Object.entries(values).map(([key, value]) => [key,
    (key === 'occurred_at' || key === 'reschedule_requested_at') && typeof value === 'string'
      ? new Date(value).toISOString()
      : (key === 'scheduled_time' || key === 'reschedule_scheduled_time') && typeof value === 'string' && value.length === 5
        ? `${value}:00`
        : ['amount_rub', 'height_cm', 'weight_kg'].includes(key) && value !== null
          ? Number(databaseDecimal.format(Number(value))) : value,
  ])));
}

function revisionConflict(entity: string) {
  return new ReppyConflictError(`${entity} уже изменён на другом устройстве.`);
}

function uuid() {
  return crypto.randomUUID();
}

function timeForDatabase(value?: string) {
  return value ? `${value}:00`.replace(/:00:00$/, ':00') : null;
}

function timeForUi(value: string | null) {
  return value ? value.slice(0, 5) : undefined;
}

export function createSupabaseRepository(
  client: SupabaseClient,
  profile: AuthProfile,
): ReppyRepository {
  let notificationRecoveryAttempted = false;
  const relationshipByStudent = new Map<string, string>();
  const trainerByStudent = new Map<string, string>();
  const remoteStudentId = new Map<string, string>();
  const remoteAssignmentId = new Map<string, string>();
  const remoteSessionId = new Map<string, string>();
  const remoteSubscriptionId = new Map<string, string>();
  const remoteExerciseDefinitionId = new Map<string, string>();
  const pendingExerciseDefinitionId = new Map<string, string>();
  const remoteExerciseInstanceId = new Map<string, string>();
  const sessionRevision = new Map<string, number>();
  const assignmentRevision = new Map<string, number>();
  const subscriptionRevision = new Map<string, number>();
  const subscriptionRelationship = new Map<string, string>();
  const studentUpdatedAt = new Map<string, string>();
  const relationshipUpdatedAt = new Map<string, string>();

  const getRemoteId = (mapping: Map<string, string>, localId: string) => {
    const existing = mapping.get(localId);
    if (existing) return existing;
    const next = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(localId) ? localId : uuid();
    mapping.set(localId, next);
    return next;
  };

  const serializeWorkout = (workout: Workout): Workout => ({
    ...clone(workout),
    exercises: workout.exercises.map((exercise) => ({
      ...exercise,
      id: getRemoteId(remoteExerciseInstanceId, exercise.id),
      exerciseId: getRemoteId(remoteExerciseDefinitionId, exercise.exerciseId),
    })),
  });

  const deserializeWorkout = (workout: Workout, slugByDefinition: Map<string, string>): Workout => cloneWorkout({
    ...clone(workout),
    exercises: workout.exercises.map((exercise) => {
      const localDefinitionId = slugByDefinition.get(exercise.exerciseId) ?? exercise.exerciseId;
      // Students can read the assigned snapshot but not the trainer's private
      // library. Keep its database IDs rather than attempting to create copies.
      remoteExerciseDefinitionId.set(localDefinitionId, exercise.exerciseId);
      remoteExerciseInstanceId.set(exercise.id, exercise.id);
      return { ...exercise, exerciseId: localDefinitionId };
    }),
  });

  async function ensureExerciseDefinitions(workouts: Workout[]) {
    const exercises = workouts.flatMap((workout) => workout.exercises);
    const missing = new Map<string, WorkoutExercise>();
    for (const exercise of exercises) {
      if (remoteExerciseDefinitionId.has(exercise.exerciseId)) continue;
      const definition = exerciseLibrary.find((item) => item.id === exercise.exerciseId);
      if (definition) {
        throw new Error(`В Supabase не найдено системное упражнение «${definition.name}».`);
      }
      missing.set(exercise.exerciseId, exercise);
    }
    if (!missing.size) return;
    if (profile.role !== 'trainer') {
      throw new Error('Это упражнение недоступно в назначенной тренировке. Попроси тренера обновить её.');
    }

    const rows = [...missing.values()].map((exercise) => {
      const groups = exerciseMuscleGroups(exercise);
      return {
        id: getRemoteId(pendingExerciseDefinitionId, exercise.exerciseId),
        owner_id: profile.id,
        name: exercise.name,
        primary_muscle: groups[0] ?? 'Другое',
        muscle_groups: groups,
        equipment: exercise.equipment ?? (exercise.loadMode === 'bodyweight' ? 'Свой вес' : 'Другое'),
        measure_type: exercise.measureType,
        load_mode: exercise.loadMode,
      };
    });
    // Keep allocated IDs stable across retries without treating a failed write as confirmed.
    throwIfError(await client.from('exercise_definitions').upsert(rows, { onConflict: 'id', ignoreDuplicates: true }));
    for (const exercise of missing.values()) {
      remoteExerciseDefinitionId.set(exercise.exerciseId, pendingExerciseDefinitionId.get(exercise.exerciseId)!);
      pendingExerciseDefinitionId.delete(exercise.exerciseId);
    }
  }

  // Real PostgREST reads are capped per response. In-memory repository adapters
  // return their complete result directly and do not expose range/order.
  type SnapshotResult = { data: unknown[] | null; error: { message: string; code?: string } | null };
  interface SnapshotQuery extends PromiseLike<SnapshotResult> { order(column: string): SnapshotQuery; range(from: number, to: number): SnapshotQuery }
  async function allRows(query: SnapshotQuery, order = 'id'): Promise<SnapshotResult> {
    if (typeof query.range !== 'function') return await query;
    for (const column of order.split(',')) query = query.order(column);
    const rows: unknown[] = [];
    for (let offset = 0; ; offset += 1000) {
      const result = await query.range(offset, offset + 999);
      if (result.error) return { ...result, data: null };
      rows.push(...(result.data ?? []));
      if ((result.data?.length ?? 0) < 1000) return { ...result, data: rows };
    }
  }

  // The progress RPC commits the snapshot, set rows and revision together.
  // PostgREST reads (including paginated ones) do not share that transaction.
  // Never publish a mixed read or use it as the base for a subsequent write.
  async function stableRead<T>(read: () => Promise<T | undefined>): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const value = await read();
      if (value !== undefined) return value;
    }
    throw new ReppyConflictError('Тренировка меняется на другом устройстве. Загрузи актуальные данные.');
  }

  function readResults(sessionId?: string) {
    const query = client.from('set_results').select('session_id, exercise_instance_id, set_number, actual_reps, actual_weight, completed');
    return allRows(sessionId ? query.eq('session_id', sessionId) : query, 'session_id,exercise_instance_id,set_number');
  }

  async function readAccount() {
    const sessionsResult = await allRows(client.from('workout_sessions').select('id, assignment_id, workout_snapshot, recorded_by_role, started_at, completed_at, mood, comment, charge_status, auto_completed, revision'));
    throwIfError(sessionsResult);
    const sessions = (sessionsResult.data ?? []) as SessionRow[];
    const revisions = new Map(sessions.map(session => [session.id, session.revision]));
    const subscriptionsQuery = profile.role === 'trainer'
      ? allRows(client.rpc('get_trainer_subscription_entries'))
      : allRows(client.from('subscription_entries').select('id, relationship_id, kind, lesson_delta, occurred_at, created_at, updated_at, amount_rub, payment_method, comment, session_id, workout_name, revision'));
    const [relationshipsResult, studentsResult, assignmentsResult, resultsResult, subscriptionsResult, definitionsResult, profilesResult] = await Promise.all([
      allRows(client.from('trainer_student_relationships').select('id, trainer_id, student_id, status, color, timezone, updated_at')),
      allRows(client.from('students').select('id, account_id, name, phone, height_cm, weight_kg, gender, contraindications, updated_at')),
      allRows(client.from('assignments').select('id, relationship_id, assigned_at, scheduled_for, scheduled_time, timezone, format, status, workout_snapshot, repeated_from_assignment_id, reschedule_scheduled_for, reschedule_scheduled_time, reschedule_requested_at, revision')),
      readResults(),
      subscriptionsQuery,
      allRows(client.from('exercise_definitions').select('id, slug, owner_id, name, primary_muscle, muscle_groups, equipment, measure_type, load_mode, archived_at')),
      allRows(client.from('profiles').select('id, display_name')),
    ]);
    for (const result of [relationshipsResult, studentsResult, assignmentsResult, resultsResult, subscriptionsResult, definitionsResult, profilesResult]) {
      throwIfError(result);
    }

    const check = await allRows(client.from('workout_sessions').select('id, revision'));
    throwIfError(check);
    const current = (check.data ?? []) as Pick<SessionRow, 'id' | 'revision'>[];
    if (revisions.size !== sessions.length || current.length !== revisions.size) return;
    for (const row of current) {
      if (!revisions.has(row.id) || revisions.get(row.id) !== row.revision) return;
      revisions.delete(row.id); // A shifting page boundary can duplicate an id.
    }
    return { relationshipsResult, studentsResult, assignmentsResult, sessionsResult, resultsResult, subscriptionsResult, definitionsResult, profilesResult };
  }

  async function load(options?: { accept?: () => boolean }): Promise<DemoState> {
    const { relationshipsResult, studentsResult, assignmentsResult, sessionsResult, resultsResult, subscriptionsResult, definitionsResult, profilesResult } = await stableRead(readAccount);
    const relationships = (relationshipsResult.data ?? []) as RelationshipRow[];
    const studentRows = (studentsResult.data ?? []) as StudentRow[];
    const assignmentRows = (assignmentsResult.data ?? []) as AssignmentRow[];
    const sessionRows = (sessionsResult.data ?? []) as SessionRow[];
    const resultRows = (resultsResult.data ?? []) as ResultRow[];
    const subscriptionRows = (subscriptionsResult.data ?? []) as SubscriptionRow[];
    const definitions = (definitionsResult.data ?? []) as DefinitionRow[];
    const slugByDefinition = new Map<string, string>();
    const systemExercises: ExerciseDefinition[] = [];
    const customExercises: ExerciseDefinition[] = [];

    for (const definition of definitions) {
      // Old workouts (including repeats) still refer to archived definitions.
      const uiId = definition.slug ?? definition.id;
      remoteExerciseDefinitionId.set(uiId, definition.id);
      slugByDefinition.set(definition.id, uiId);
      if (definition.archived_at || (definition.owner_id !== null && definition.owner_id !== profile.id)) continue;
      const primaryMuscle = definition.primary_muscle === 'Другое' ? undefined : definition.primary_muscle as ExerciseDefinition['primaryMuscle'];
      const groups = exerciseMuscleGroups({ primaryMuscle, muscleGroups: definition.muscle_groups as ExerciseDefinition['muscleGroups'] });
      const catalog = definition.owner_id === null ? systemExercises : customExercises;
      catalog.push({
        id: uiId,
        name: definition.name,
        primaryMuscle: primaryMuscle ?? groups[0],
        muscleGroups: groups,
        equipment: definition.equipment,
        measureType: definition.measure_type,
        loadMode: definition.load_mode,
      });
    }
    // A read superseded by a local edit must not change its optimistic base
    // revisions. Otherwise the queued old snapshot could overwrite a real
    // change from another device using a newly fetched revision number.
    const acceptRevisions = options?.accept?.() ?? true;
    for (const relationship of relationships) {
      relationshipByStudent.set(relationship.student_id, relationship.id);
      trainerByStudent.set(relationship.student_id, relationship.trainer_id);
      remoteStudentId.set(relationship.student_id, relationship.student_id);
      if (acceptRevisions) relationshipUpdatedAt.set(relationship.student_id, relationship.updated_at);
    }
    if (acceptRevisions) for (const student of studentRows) studentUpdatedAt.set(student.id, student.updated_at);
    for (const assignment of assignmentRows) {
      remoteAssignmentId.set(assignment.id, assignment.id);
      if (acceptRevisions) assignmentRevision.set(assignment.id, assignment.revision);
    }
    for (const session of sessionRows) {
      remoteSessionId.set(session.id, session.id);
      if (acceptRevisions) sessionRevision.set(session.id, session.revision);
    }
    for (const entry of subscriptionRows) {
      remoteSubscriptionId.set(entry.id, entry.id);
      subscriptionRelationship.set(entry.id, entry.relationship_id);
      if (acceptRevisions) subscriptionRevision.set(entry.id, entry.revision);
    }

    const relationshipById = new Map(relationships.map((row) => [row.id, row]));
    const trainerNames = new Map(((profilesResult.data ?? []) as { id: string; display_name: string }[]).map((row) => [row.id, row.display_name]));
    const assignmentById = new Map(assignmentRows.map((row) => [row.id, row]));
    const resultsBySession = new Map<string, ResultRow[]>();
    for (const result of resultRows) {
      const list = resultsBySession.get(result.session_id) ?? [];
      list.push(result);
      resultsBySession.set(result.session_id, list);
      remoteExerciseInstanceId.set(result.exercise_instance_id, result.exercise_instance_id);
    }

    const students: Student[] = studentRows.flatMap((student) => {
      const relationship = relationships.find((item) => item.student_id === student.id);
      if (!relationship) return [];
      return [{
        id: student.id,
        name: student.name,
        status: relationship.status,
        color: relationship.color,
        height: numberOrUndefined(student.height_cm),
        weight: numberOrUndefined(student.weight_kg),
        gender: student.gender ?? undefined,
        phone: student.phone ?? undefined,
        contraindications: student.contraindications ?? undefined,
      }];
    });

    const assignments: Assignment[] = assignmentRows.flatMap((assignment) => {
      const relationship = relationshipById.get(assignment.relationship_id);
      if (!relationship) return [];
      if (profile.role === 'student' && assignment.status === 'assigned' && !assignment.workout_snapshot.exercises.length) return [];
      const rescheduleRequest = assignment.reschedule_scheduled_for && assignment.reschedule_scheduled_time && assignment.reschedule_requested_at
        ? {
            scheduledFor: assignment.reschedule_scheduled_for,
            scheduledTime: timeForUi(assignment.reschedule_scheduled_time) ?? '',
            requestedAt: assignment.reschedule_requested_at,
          }
        : undefined;
      return [{
        id: assignment.id,
        revision: assignment.revision,
        timezone: assignment.timezone || relationship.timezone || 'UTC',
        relationshipId: relationship.id,
        trainerName: trainerNames.get(relationship.trainer_id),
        studentId: relationship.student_id,
        assignedAt: assignment.assigned_at,
        scheduledFor: assignment.scheduled_for,
        scheduledTime: timeForUi(assignment.scheduled_time),
        format: assignment.format,
        status: assignment.status,
        workoutSnapshot: deserializeWorkout(assignment.workout_snapshot, slugByDefinition),
        repeatedFromAssignmentId: assignment.repeated_from_assignment_id ?? undefined,
        rescheduleRequest,
      }];
    });

    const sessions: WorkoutSession[] = sessionRows.flatMap((session) => {
      const assignment = assignmentById.get(session.assignment_id);
      const relationship = assignment && relationshipById.get(assignment.relationship_id);
      if (!relationship) return [];
      if (profile.role === 'student' && !session.completed_at && !session.workout_snapshot.exercises.length) return [];
      const workout = deserializeWorkout(session.workout_snapshot, slugByDefinition);
      for (const exercise of workout.exercises) remoteExerciseInstanceId.set(exercise.id, exercise.id);
      return [{
        id: session.id,
        revision: session.revision,
        assignmentId: session.assignment_id,
        studentId: relationship.student_id,
        workoutSnapshot: workout,
        startedAt: session.started_at,
        recordedBy: session.recorded_by_role,
        completedAt: session.completed_at ?? undefined,
        autoCompleted: session.auto_completed,
        mood: session.mood ?? undefined,
        comment: session.comment ?? undefined,
        subscriptionChargeStatus: session.charge_status ?? undefined,
        results: (resultsBySession.get(session.id) ?? []).sort((a, b) => a.set_number - b.set_number).map((result) => ({
          exerciseId: result.exercise_instance_id,
          setNumber: result.set_number,
          actualReps: result.actual_reps,
          actualWeight: Number(result.actual_weight),
          completed: result.completed,
        })),
      }];
    });

    const subscriptionEntries: SubscriptionEntry[] = subscriptionRows.flatMap((entry) => {
      const relationship = relationshipById.get(entry.relationship_id);
      if (!relationship) return [];
      return [{
        id: entry.id,
        relationshipId: relationship.id,
        trainerName: trainerNames.get(relationship.trainer_id),
        // DemoState uses one stable local trainer id. Remote relationship UUIDs
        // are kept in the repository maps and must not leak into ledger filters.
        trainerId: TRAINER_ID,
        studentId: relationship.student_id,
        kind: entry.kind,
        lessonDelta: entry.lesson_delta,
        occurredAt: entry.occurred_at,
        createdAt: entry.created_at,
        updatedAt: entry.updated_at ?? undefined,
        revision: entry.revision,
        amountRub: numberOrUndefined(entry.amount_rub),
        paymentMethod: entry.payment_method ?? undefined,
        comment: entry.comment ?? undefined,
        sessionId: entry.session_id ?? undefined,
        workoutName: entry.workout_name ?? undefined,
      }];
    });

    const ownStudent = profile.role === 'student'
      ? studentRows.find((student) => student.account_id === profile.id)?.id
      : undefined;
    const state: DemoState = {
      schemaVersion: 7,
      loggedIn: true,
      role: profile.role,
      activeStudentId: ownStudent ?? students[0]?.id ?? '',
      trainerConnections: relationships.filter((row) => row.status === 'active').map((row) => ({ relationshipId: row.id, studentId: row.student_id, trainerName: trainerNames.get(row.trainer_id) ?? 'Тренер' })),
      students,
      assignments,
      sessions,
      subscriptionEntries,
      systemExercises,
      customExercises,
    };
    // An accepted reload establishes a fresh editing baseline, including after
    // a lost acknowledgement followed by a conflict. A superseded background
    // read must leave the original uncertain write available for reconciliation.
    if (acceptRevisions) {
      progressBases.clear();
      for (const session of state.sessions) {
        const payload = progressPayload(session);
        progressBases.set(session.id, { local: clone(payload), remote: clone(payload) });
      }
      uncertainProgress.clear();
      uncertainReschedules.clear();
      uncertainUpdates.clear();
      uncertainProfileUpdates.clear();
      acceptedProfileSteps.clear();
      uncertainPaymentDeletes.clear();
    }
    if (!notificationRecoveryAttempted) {
      notificationRecoveryAttempted = true;
      requestTelegramDelivery();
    }
    return state;
  }

  async function save() {
    // Hosted persistence is command-based. LocalStorageRepository still saves snapshots.
  }

  function requestTelegramDelivery() {
    // The database outbox and server scheduler own delivery. A slow notification
    // request must not hold up acknowledgement of an already committed command.
    void client.functions.invoke('telegram-notifications', { body: {} })
      .then(({ error }) => {
        if (error) recordPersistence('notification.delivery', 'error', performance.now());
      })
      .catch(() => recordPersistence('notification.delivery', 'error', performance.now()));
  }

  const uncertainProgress = new Map<string, ProgressPayload & { revision: number }>();
  const uncertainReschedules = new Set<string>();

  const uncertainUpdates = new Map<string, { revision: number; values: Record<string, unknown> }>();
  const uncertainProfileUpdates = new Map<string, { updatedAt: string | undefined; values: Record<string, unknown> }>();
  const acceptedProfileSteps = new Map<string, { fingerprint: string; updatedAt: string }>();
  const uncertainPaymentDeletes = new Map<string, { remoteId: string; relationshipId: string; revision: number }>();

  async function updateProfileRow(table: 'students' | 'trainer_student_relationships', localId: string, remoteId: string,
    values: Record<string, unknown>, timestamps: Map<string, string>, entity: string): Promise<string> {
    const key = `${table}:${localId}`;
    const uncertain = uncertainProfileUpdates.get(key);
    if (uncertain) {
      const remote = await client.from(table).select('*').eq('id', remoteId).maybeSingle();
      throwIfError(remote);
      const row = remote.data;
      if (!row) throw revisionConflict(entity);
      const saved = Object.fromEntries(Object.keys(uncertain.values).map((column) => [column, row[column]]));
      // updated_at has no sequence number. Reconcile equivalent intended fields
      // without rewriting the row; a different payload still requires reload.
      if (row.updated_at !== uncertain.updatedAt
        && canonicalUpdateValues(saved) === canonicalUpdateValues(uncertain.values)
        && canonicalUpdateValues(values) === canonicalUpdateValues(uncertain.values)) {
        timestamps.set(localId, row.updated_at);
        uncertainProfileUpdates.delete(key);
        return row.updated_at;
      }
      if (row.updated_at !== uncertain.updatedAt) throw revisionConflict(entity);
    }
    const expectedUpdatedAt = timestamps.get(localId);
    try {
      let query = client.from(table).update(values).eq('id', remoteId);
      if (expectedUpdatedAt) query = query.eq('updated_at', expectedUpdatedAt);
      const updated = await query.select('updated_at').maybeSingle();
      throwIfError(updated);
      if (!updated.data) throw revisionConflict(entity);
      timestamps.set(localId, updated.data.updated_at);
      uncertainProfileUpdates.delete(key);
      return updated.data.updated_at;
    } catch (reason) {
      if (isTransientPersistenceError(reason)) {
        uncertainProfileUpdates.set(key, { updatedAt: expectedUpdatedAt, values: clone(values) });
      }
      throw reason;
    }
  }

  async function updateRevisionedRow(table: 'assignments' | 'subscription_entries', localId: string, remoteId: string,
    values: Record<string, unknown>, revisions: Map<string, number>, entity: string, baselineRevision?: number) {
    const key = `${table}:${localId}`;
    const uncertain = uncertainUpdates.get(key);
    if (uncertain) {
      const remote = await client.from(table).select('*').eq('id', remoteId).maybeSingle();
      throwIfError(remote);
      const row = remote.data;
      if (!row) throw revisionConflict(entity);
      const saved = Object.fromEntries(Object.keys(uncertain.values).map((column) => [column, row[column]]));
      // Only the immediately following revision with the full intended payload
      // can acknowledge a lost response. Later changes still require a reload.
      if (row.revision === uncertain.revision + 1
        && canonicalUpdateValues(saved) === canonicalUpdateValues(uncertain.values)
        && canonicalUpdateValues(values) === canonicalUpdateValues(uncertain.values)) {
        revisions.set(localId, row.revision);
        uncertainUpdates.delete(key);
        return;
      }
      if (row.revision !== uncertain.revision) throw revisionConflict(entity);
    }
    const expectedRevision = baselineRevision ?? revisions.get(localId);
    try {
      let query = client.from(table).update(values).eq('id', remoteId);
      if (expectedRevision !== undefined) query = query.eq('revision', expectedRevision);
      const updated = await query.select('revision').maybeSingle();
      throwIfError(updated);
      if (!updated.data) throw revisionConflict(entity);
      revisions.set(localId, updated.data.revision);
      uncertainUpdates.delete(key);
    } catch (reason) {
      if (expectedRevision !== undefined && isTransientPersistenceError(reason)) {
        uncertainUpdates.set(key, { revision: expectedRevision, values: clone(values) });
      }
      throw reason;
    }
  }

  function progressPayload(session: WorkoutSession) {
    return { snapshot: serializeWorkout(session.workoutSnapshot), results: session.results.map(result => ({
      exerciseInstanceId: getRemoteId(remoteExerciseInstanceId, result.exerciseId), setNumber: result.setNumber,
      actualReps: result.actualReps, actualWeight: result.actualWeight, completed: result.completed,
    })) };
  }
  type ProgressPayload = ReturnType<typeof progressPayload>;
  const progressBases = new Map<string, { local: ProgressPayload; remote: ProgressPayload }>();

  function sameProgress(a: ProgressPayload, b: ProgressPayload) {
    const sorted = (rows: ProgressPayload['results']) => [...rows].sort((x, y) =>
      x.exerciseInstanceId.localeCompare(y.exerciseInstanceId) || x.setNumber - y.setNumber);
    return canonicalJson(a.snapshot) === canonicalJson(b.snapshot)
      && canonicalJson(sorted(a.results)) === canonicalJson(sorted(b.results));
  }

  function readProgress(sessionId: string, started?: SessionRow) {
    return stableRead(async () => {
      let row = started;
      started = undefined;
      if (!row) {
        const response = await client.from('workout_sessions').select('revision, workout_snapshot, completed_at').eq('id', sessionId).single();
        throwIfError(response);
        if (!response.data) throw revisionConflict('Тренировка');
        row = response.data as SessionRow;
      }
      const revision = row.revision;
      const results = await readResults(sessionId);
      throwIfError(results);
      const check = await client.from('workout_sessions').select('revision').eq('id', sessionId).single();
      throwIfError(check);
      if (check.data?.revision !== revision) return;
      const payload: ProgressPayload = { snapshot: row.workout_snapshot,
        results: ((results.data ?? []) as ResultRow[]).map(result => ({ exerciseInstanceId: result.exercise_instance_id,
          setNumber: result.set_number, actualReps: result.actual_reps, actualWeight: Number(result.actual_weight), completed: result.completed })) };
      return { revision, payload, completedAt: row.completed_at };
    });
  }

  async function saveProgress(session: WorkoutSession) {
    const sessionId = getRemoteId(remoteSessionId, session.id);
    const baseline = progressBases.get(session.id);
    const local = progressPayload(session);
    const acknowledge = (revision: number, { snapshot, results }: ProgressPayload) => {
      sessionRevision.set(session.id, revision);
      progressBases.set(session.id, { local: clone(local), remote: clone({ snapshot, results }) });
      uncertainProgress.delete(session.id);
    };
    // Both a lost response and a direct conflict can mean this exact edit
    // was committed. Never acknowledge or merge across a completion boundary.
    const reconcile = (remote: Awaited<ReturnType<typeof readProgress>>, expected: number, sent: ProgressPayload) => {
      if ((remote.completedAt ?? null) !== (session.completedAt ?? null)) throw revisionConflict('Тренировка');
      if (remote.revision > expected && sameProgress(remote.payload, sent)) {
        acknowledge(remote.revision, sent);
        return true;
      }
      if (session.completedAt && remote.revision !== expected) throw revisionConflict('Тренировка');
      return false;
    };
    let observed: { revision: number; payload: ProgressPayload } | undefined;
    const uncertain = uncertainProgress.get(session.id);
    if (uncertain) {
      const remote = await readProgress(sessionId);
      if (reconcile(remote, uncertain.revision, uncertain)) return;
      if (remote.revision !== uncertain.revision) {
        if (!baseline) throw revisionConflict('Тренировка');
        observed = remote;
      }
    }
    let payload = baseline ? mergeProgress(baseline.local, local, observed?.payload ?? baseline.remote) : local;
    let revision = observed?.revision ?? sessionRevision.get(session.id) ?? 1;
    for (let retry = 0; ; retry++) {
      const attempt = { revision, ...payload };
      try {
        const progress = await client.rpc('save_session_progress', { p_session_id: sessionId,
          p_expected_revision: revision, p_workout_snapshot: payload.snapshot, p_results: payload.results });
        throwIfError(progress);
        acknowledge((progress.data as SessionRow).revision, payload);
        return;
      } catch (reason) {
        if (isTransientPersistenceError(reason)) uncertainProgress.set(session.id, attempt);
        if (!(reason instanceof ReppyConflictError)) throw reason;
        const remote = await readProgress(sessionId);
        if (reconcile(remote, revision, payload)) return;
        if (!baseline || remote.completedAt || retry >= 2) throw reason;
        payload = mergeProgress(baseline.local, local, remote.payload);
        revision = remote.revision;
      }
    }
  }

  async function requestReschedule(assignment: Assignment) {
    const request = assignment.rescheduleRequest;
    const revision = assignment.revision;
    if (!request) throw new Error('Ученик может только запросить перенос.');
    const unavailable = () => new ReppyConflictError('Занятие изменилось или больше недоступно для переноса.');
    if (!revision || assignmentRevision.get(assignment.id) !== revision) throw unavailable();
    const id = getRemoteId(remoteAssignmentId, assignment.id);
    if (uncertainReschedules.has(id)) {
      // The response may have been lost after the notification was created.
      // Read before retrying and never substitute a newer revision.
      const read = await client.from('assignments')
        .select('revision, status, format, reschedule_scheduled_for, reschedule_scheduled_time, reschedule_requested_at')
        .eq('id', id).maybeSingle();
      throwIfError(read);
      const row = read.data;
      if (!row || row.status !== 'assigned' || row.format !== 'in-person') throw unavailable();
      if (row.revision === revision + 1 && row.reschedule_requested_at
        && row.reschedule_scheduled_for === request.scheduledFor
        && row.reschedule_scheduled_time === request.scheduledTime + ':00') {
        assignmentRevision.set(assignment.id, row.revision);
        uncertainReschedules.delete(id);
        return;
      }
      if (row.revision !== revision || row.reschedule_requested_at) throw unavailable();
    }
    try {
      const response = await client.rpc('request_assignment_reschedule', {
        p_assignment_id: id,
        p_scheduled_for: request.scheduledFor,
        p_scheduled_time: request.scheduledTime,
        p_expected_revision: revision,
      });
      if (response.error?.code === '22023') {
        throw new ReppyConflictError('Выбранное время недоступно. Обнови расписание и выбери другое время.');
      }
      if (response.error?.code === '42501' || response.error?.code === 'PT409') throw unavailable();
      throwIfError(response);
      assignmentRevision.set(assignment.id, (response.data as AssignmentRow).revision);
      uncertainReschedules.delete(id);
    } catch (reason) {
      if (isTransientPersistenceError(reason)) uncertainReschedules.add(id);
      throw reason;
    }
  }

  async function execute(command: ReppyCommand, state: DemoState) {
    let telegramNotificationCreated = false;
    if (command.type === 'exercise-definition.create') {
      if (profile.role !== 'trainer') throw new Error('Только тренер может сохранять свои упражнения.');
      const definition = command.definition;
      const definitionId = remoteExerciseDefinitionId.get(definition.id) ?? getRemoteId(pendingExerciseDefinitionId, definition.id);
      const groups = exerciseMuscleGroups(definition);
      throwIfError(await client.from('exercise_definitions').upsert({
        id: definitionId,
        owner_id: profile.id,
        name: definition.name.trim(),
        primary_muscle: groups[0] ?? 'Другое',
        muscle_groups: groups,
        equipment: definition.equipment,
        measure_type: definition.measureType,
        load_mode: definition.loadMode,
      }, { onConflict: 'id', ignoreDuplicates: true }));
      remoteExerciseDefinitionId.set(definition.id, definitionId);
      pendingExerciseDefinitionId.delete(definition.id);
    } else if (command.type === 'exercise-definition.update') {
      if (profile.role !== 'trainer') throw new Error('Только тренер может изменять свои упражнения.');
      const definition = command.definition;
      const definitionId = getRemoteId(remoteExerciseDefinitionId, definition.id);
      const groups = exerciseMuscleGroups(definition);
      throwIfError(await client.from('exercise_definitions').update({
        name: definition.name.trim(),
        primary_muscle: groups[0] ?? 'Другое',
        muscle_groups: groups,
        equipment: definition.equipment,
        measure_type: definition.measureType,
        load_mode: definition.loadMode,
      }).eq('id', definitionId));
    } else if (command.type === 'student.create') {
      if (profile.role !== 'trainer') throw new Error('Только тренер может добавить ученика.');
      const student = command.student;
      const studentId = getRemoteId(remoteStudentId, student.id);
      const relationshipId = uuid();
      throwIfError(await client.from('students').insert({
        id: studentId,
        created_by: profile.id,
        name: student.name,
        phone: student.phone || null,
        height_cm: student.height ?? null,
        weight_kg: student.weight ?? null,
        gender: student.gender ?? null,
        contraindications: student.contraindications || null,
      }));
      throwIfError(await client.from('trainer_student_relationships').insert({
        id: relationshipId,
        trainer_id: profile.id,
        student_id: studentId,
        status: 'invited',
        color: student.color,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      }));
      relationshipByStudent.set(student.id, relationshipId);
      trainerByStudent.set(student.id, profile.id);
    } else if (command.type === 'student.invitation.delete') {
      if (profile.role !== 'trainer') throw new Error('Только тренер может удалить приглашение.');
      const studentId = getRemoteId(remoteStudentId, command.studentId);
      const result = await client.rpc('delete_pending_student', { p_student_id: studentId });
      if (result.error?.code === '40001') throw new ReppyConflictError('Ученик уже принял приглашение. Обнови список учеников.');
      throwIfError(result);
    } else if (command.type === 'student.update') {
      const student = command.student;
      const values = {
        name: student.name,
        phone: student.phone || null,
        height_cm: student.height ?? null,
        weight_kg: student.weight ?? null,
        gender: student.gender ?? null,
        contraindications: student.contraindications || null,
      };
      const fingerprint = canonicalUpdateValues({ ...values, color: student.color });
      const remoteId = getRemoteId(remoteStudentId, student.id);
      const accepted = acceptedProfileSteps.get(student.id);
      if (accepted) {
        if (accepted.fingerprint !== fingerprint) throw revisionConflict('Профиль ученика');
        const current = await client.from('students').select('updated_at').eq('id', remoteId).maybeSingle();
        throwIfError(current);
        if (current.data?.updated_at !== accepted.updatedAt) throw revisionConflict('Профиль ученика');
      } else {
        const updatedAt = await updateProfileRow('students', student.id, remoteId, values, studentUpdatedAt, 'Профиль ученика');
        if (profile.role === 'trainer') acceptedProfileSteps.set(student.id, { fingerprint, updatedAt });
      }
      if (profile.role === 'trainer') {
        await updateProfileRow('trainer_student_relationships', student.id, relationshipByStudent.get(student.id)!,
          { color: student.color }, relationshipUpdatedAt, 'Карточка ученика');
      }
      acceptedProfileSteps.delete(student.id);
    } else if (command.type === 'assignment.create') {
      if (profile.role !== 'trainer') throw new Error('Только тренер может назначить тренировку.');
      const assignment = command.assignment;
      validateAssignedWorkout(assignment.workoutSnapshot);
      await ensureExerciseDefinitions([assignment.workoutSnapshot]);
      const relationshipId = relationshipByStudent.get(assignment.studentId);
      if (!relationshipId) throw new Error('Не найдена связь тренера с учеником.');
      throwIfError(await client.from('assignments').upsert({
        id: getRemoteId(remoteAssignmentId, assignment.id),
        relationship_id: relationshipId,
        assigned_at: assignment.assignedAt,
        scheduled_for: assignment.scheduledFor,
        scheduled_time: assignment.format === 'in-person' ? timeForDatabase(assignment.scheduledTime) : null,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        format: assignment.format,
        status: 'assigned',
        workout_snapshot: serializeWorkout(assignment.workoutSnapshot),
        repeated_from_assignment_id: assignment.repeatedFromAssignmentId
          ? getRemoteId(remoteAssignmentId, assignment.repeatedFromAssignmentId)
          : null,
      }, { onConflict: 'id', ignoreDuplicates: true }));
      assignmentRevision.set(assignment.id, 1);
      telegramNotificationCreated = true;
    } else if (command.type === 'assignment.update') {
      const assignment = command.assignment;
      if (profile.role === 'student') {
        await requestReschedule(assignment);
      } else {
        await ensureExerciseDefinitions([assignment.workoutSnapshot]);
        await updateRevisionedRow('assignments', assignment.id, getRemoteId(remoteAssignmentId, assignment.id), {
          scheduled_for: assignment.scheduledFor,
          scheduled_time: assignment.format === 'in-person' ? timeForDatabase(assignment.scheduledTime) : null,
          timezone: assignment.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          format: assignment.format,
          workout_snapshot: serializeWorkout(assignment.workoutSnapshot),
          repeated_from_assignment_id: assignment.repeatedFromAssignmentId
            ? getRemoteId(remoteAssignmentId, assignment.repeatedFromAssignmentId)
            : null,
          reschedule_scheduled_for: assignment.rescheduleRequest?.scheduledFor ?? null,
          reschedule_scheduled_time: timeForDatabase(assignment.rescheduleRequest?.scheduledTime),
          reschedule_requested_at: assignment.rescheduleRequest?.requestedAt ?? null,
        }, assignmentRevision, 'Назначение');
      }
      telegramNotificationCreated = true;
    } else if (command.type === 'assignment.delete') {
      if (command.sessionId) {
        throwIfError(await client.rpc('archive_workout_session', {
          p_session_id: getRemoteId(remoteSessionId, command.sessionId),
        }));
      } else {
        throwIfError(await client.from('assignments').delete().eq('id', getRemoteId(remoteAssignmentId, command.assignmentId)));
      }
      telegramNotificationCreated = true;
    } else if (command.type === 'session.start') {
      const session = command.session;
      validateAssignedWorkout(session.workoutSnapshot);
      await ensureExerciseDefinitions([session.workoutSnapshot]);
      const sessionId = getRemoteId(remoteSessionId, session.id);
      const started = await client.rpc('start_workout_session_with_id', {
        p_assignment_id: getRemoteId(remoteAssignmentId, session.assignmentId),
        p_session_id: sessionId,
      });
      throwIfError(started);
      const saved = started.data as SessionRow;
      const remote = await readProgress(saved.id, saved);
      if (remote.completedAt) throw revisionConflict('Тренировка');
      remoteSessionId.set(session.id, saved.id);
      sessionRevision.set(session.id, remote.revision);
      progressBases.set(session.id, { local: clone(progressPayload(session)), remote: clone(remote.payload) });
    } else if (command.type === 'session.progress') {
      const session = state.sessions.find((item) => item.id === command.sessionId);
      if (!session) throw new Error('Сессия не найдена.');
      await ensureExerciseDefinitions([session.workoutSnapshot]);
      await saveProgress(session);
    } else if (command.type === 'session.complete') {
      const completed = await client.rpc('complete_workout_session', {
        p_session_id: getRemoteId(remoteSessionId, command.sessionId),
        p_charge_subscription: command.chargeSubscription,
      });
      throwIfError(completed);
      sessionRevision.set(command.sessionId, (completed.data as SessionRow).revision);
      telegramNotificationCreated = profile.role === 'student';
    } else if (command.type === 'session.charge') {
      const updated = await client.rpc('set_session_charge', { p_session_id: getRemoteId(remoteSessionId, command.sessionId), p_charged: command.charged });
      throwIfError(updated);
      sessionRevision.set(command.sessionId, (updated.data as SessionRow).revision);
    } else if (command.type === 'session.feedback') {
      throwIfError(await client.rpc('save_session_feedback', {
        p_session_id: getRemoteId(remoteSessionId, command.sessionId),
        p_mood: command.mood ?? null,
        p_comment: command.comment.trim() || null,
      }));
    } else if (command.type === 'session.archive') {
      throwIfError(await client.rpc('archive_workout_session', {
        p_session_id: getRemoteId(remoteSessionId, command.session.id),
      }));
    } else if (command.type === 'subscription.clear') {
      if (profile.role !== 'trainer') throw new Error('Только тренер может удалять абонемент.');
      const relationshipId = relationshipByStudent.get(command.studentId);
      if (!relationshipId) throw new Error('Не найдена связь абонемента с учеником.');
      throwIfError(await client.rpc('delete_subscription', { p_relationship_id: relationshipId }));
    } else if (command.type === 'subscription.payment.delete') {
      if (profile.role !== 'trainer') throw new Error('Только тренер может удалять абонемент.');
      const uncertain = uncertainPaymentDeletes.get(command.entryId);
      const remoteId = uncertain?.remoteId ?? getRemoteId(remoteSubscriptionId, command.entryId);
      const revision = uncertain?.revision ?? subscriptionRevision.get(command.entryId) ?? 1;
      let alreadyDeleted = false;
      if (uncertain) {
        const payment = await client.from('subscription_entries').select('id, relationship_id, kind, revision').eq('id', remoteId).maybeSingle();
        throwIfError(payment);
        // An invisible payment alone is not proof of deletion: recheck the
        // owning relationship through RLS, including account and archive state.
        const relationship = await client.from('trainer_student_relationships').select('trainer_id, status')
          .eq('id', uncertain.relationshipId).maybeSingle();
        throwIfError(relationship);
        if (!relationship.data || relationship.data.trainer_id !== profile.id || relationship.data.status === 'archived'
          || (payment.data && (payment.data.relationship_id !== uncertain.relationshipId
            || payment.data.kind !== 'payment' || payment.data.revision !== revision))) {
          uncertainPaymentDeletes.delete(command.entryId);
          throw revisionConflict('Платёж');
        }
        alreadyDeleted = !payment.data;
        if (alreadyDeleted) {
          const currentUser = await client.auth.getUser();
          throwIfError(currentUser);
          if (currentUser.data.user?.id !== profile.id) {
            uncertainPaymentDeletes.delete(command.entryId);
            throw revisionConflict('Платёж');
          }
        }
      }
      if (!alreadyDeleted) {
        try {
          throwIfError(await client.rpc('delete_subscription_payment', { p_entry_id: remoteId, p_expected_revision: revision }));
        } catch (reason) {
          const relationshipId = uncertain?.relationshipId ?? subscriptionRelationship.get(command.entryId);
          if (isTransientPersistenceError(reason) && relationshipId) {
            uncertainPaymentDeletes.set(command.entryId, { remoteId, relationshipId, revision });
          } else {
            uncertainPaymentDeletes.delete(command.entryId);
          }
          throw reason;
        }
      }
      uncertainPaymentDeletes.delete(command.entryId);
      remoteSubscriptionId.delete(command.entryId);
      subscriptionRevision.delete(command.entryId);
      subscriptionRelationship.delete(command.entryId);
    } else {
      const entry = command.entry;
      if (entry.kind !== 'payment') throw new Error('Можно изменять только пополнения.');
      const relationshipId = relationshipByStudent.get(entry.studentId);
      if (!relationshipId) throw new Error('Не найдена связь абонемента с учеником.');
      const values = {
        relationship_id: relationshipId,
        kind: 'payment' as const,
        lesson_delta: entry.lessonDelta,
        occurred_at: entry.occurredAt,
        amount_rub: entry.amountRub ?? 0,
        payment_method: entry.paymentMethod,
        comment: entry.comment || null,
      };
      if (command.type === 'subscription.payment.create') {
        throwIfError(await client.from('subscription_entries').upsert({
          id: getRemoteId(remoteSubscriptionId, entry.id),
          ...values,
        }, { onConflict: 'id', ignoreDuplicates: true }));
        subscriptionRevision.set(entry.id, 1);
        subscriptionRelationship.set(entry.id, relationshipId);
      } else {
        await updateRevisionedRow('subscription_entries', entry.id, getRemoteId(remoteSubscriptionId, entry.id), {
          lesson_delta: values.lesson_delta,
          occurred_at: values.occurred_at,
          amount_rub: values.amount_rub,
          payment_method: values.payment_method,
          comment: values.comment,
        }, subscriptionRevision, 'Платёж', command.expectedRevision);
      }
    }

    if (telegramNotificationCreated) {
      requestTelegramDelivery();
    }
  }

  async function createStudentInvitation(name: string, studentId?: string) {
    if (profile.role !== 'trainer') throw new Error('Только тренер может приглашать учеников.');
    if (studentId) {
      const relationshipId = relationshipByStudent.get(studentId);
      if (!relationshipId) throw new Error('Ученик не найден. Обнови страницу.');
      const result = await client.rpc('create_student_invitation', { p_relationship_id: relationshipId });
      throwIfError(result);
      const link = result.data as { token: string; expiresAt: string };
      if (!link?.token || !Number.isFinite(Date.parse(link.expiresAt))) throw new Error('Не удалось получить ссылку. Повтори попытку.');
      return { student: { id: studentId, name, status: 'invited' as const, color: 'orange' as const }, ...link };
    }
    const result = await client.rpc('create_student_with_invitation', {
      p_name: name.trim(),
      p_color: 'orange',
      p_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });
    throwIfError(result);
    const created = result.data as {
      studentId: string;
      relationshipId: string;
      token: string;
      expiresAt: string;
    };
    if (!created?.studentId || !created.relationshipId || !created.token || !Number.isFinite(Date.parse(created.expiresAt))) {
      throw new Error('Не удалось получить ссылку. Обнови список учеников и проверь, добавлен ли ученик.');
    }
    const student: Student = {
      id: created.studentId,
      name: name.trim(),
      status: 'invited',
      color: 'orange',
    };
    remoteStudentId.set(student.id, student.id);
    relationshipByStudent.set(student.id, created.relationshipId);
    trainerByStudent.set(student.id, profile.id);
    return { student, token: created.token, expiresAt: created.expiresAt };
  }

  return {
    load,
    save,
    execute,
    createStudentInvitation,
    subscribe(onChange) {
      let active = true;
      const refresh = () => { if (active) onChange(); };
      let channel = client.channel(`reppy-sync:${profile.id}:${uuid()}`);
      for (const table of REALTIME_TABLES) {
        channel = channel.on('postgres_changes', {
          event: '*',
          schema: 'public',
          table,
        }, refresh);
      }
      void client.realtime.setAuth().then(() => {
        if (active) channel.subscribe((status) => {
          // Realtime does not replay changes missed before joining or while
          // disconnected. Rejoining must establish a fresh snapshot.
          if (status === 'SUBSCRIBED') refresh();
        });
      }).catch(() => undefined);
      return () => {
        active = false;
        void client.removeChannel(channel);
      };
    },
    async clear() {
      progressBases.clear();
      uncertainProfileUpdates.clear();
      acceptedProfileSteps.clear();
      uncertainPaymentDeletes.clear();
      subscriptionRelationship.clear();
      relationshipByStudent.clear();
      trainerByStudent.clear();
      remoteStudentId.clear();
      remoteAssignmentId.clear();
      remoteSessionId.clear();
      remoteSubscriptionId.clear();
      remoteExerciseDefinitionId.clear();
      remoteExerciseInstanceId.clear();
      sessionRevision.clear();
      assignmentRevision.clear();
      subscriptionRevision.clear();
      studentUpdatedAt.clear();
      relationshipUpdatedAt.clear();
    },
  };
}
