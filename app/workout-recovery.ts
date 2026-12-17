import type { DemoState, Role, WorkoutSession } from './reppy-data.ts';
import { ReppyConflictError, type KeyValueStorage, type ReppyRepository } from './reppy-repository.ts';
import { isTransientPersistenceError } from './persistence-queue.ts';
import { isWorkoutExercise } from './ui-persistence.ts';

type Account = { id: string; role: Role };
type Recovery = { state: DemoState; pending: WorkoutSession[]; savedAt: number };
const keyFor = (accountId: string) => 'reppy-active-v1:' + accountId;

function validSession(session: WorkoutSession) {
  return typeof session?.id === 'string' && !session.completedAt && typeof session.assignmentId === 'string'
    && typeof session.workoutSnapshot?.name === 'string' && Array.isArray(session.workoutSnapshot.exercises)
    && session.workoutSnapshot.exercises.every(isWorkoutExercise)
    && Array.isArray(session.results) && session.results.every(row => typeof row.exerciseId === 'string'
      && Number.isInteger(row.setNumber) && row.setNumber > 0 && typeof row.completed === 'boolean'
      && Number.isFinite(row.actualReps) && Number.isFinite(row.actualWeight));
}

export function readRecovery(storage: Pick<KeyValueStorage, 'getItem'>, accountId: string): Recovery | null {
  try {
    const raw = storage.getItem(keyFor(accountId));
    if (!raw) return null;
    const { state, pending, savedAt }: Recovery = JSON.parse(raw);
    if (!Number.isFinite(savedAt) || (!pending.length && Date.now() - savedAt > 7 * 86400000)
      || state.schemaVersion !== 7 || !['student', 'trainer'].includes(state.role)
      || !Array.isArray(state.students) || !Array.isArray(state.assignments)
      || !state.sessions.length || !state.sessions.every(session => validSession(session)
        && state.assignments.some(a => a.id === session.assignmentId && a.studentId === session.studentId))
      || !pending.every(session => validSession(session) && state.sessions.some(s => s.id === session.id
        && s.assignmentId === session.assignmentId && s.studentId === session.studentId))) return null;
    // Older drafts have no catalog. A damaged optional list must not block
    // recovery of valid workout data.
    if (!Array.isArray(state.systemExercises) || !state.systemExercises.every(item =>
      isWorkoutExercise({ ...item, exerciseId: item?.id, plannedSets: [] }))) delete state.systemExercises;
    return { state, pending, savedAt };
  } catch { return null; }
}

// Only active workouts and the public catalog used by their picker.
// No private library, credentials, profile details, ledger or past workouts.
function activeWorkouts(data: DemoState): DemoState {
  const sessions = data.sessions.filter(s => !s.completedAt);
  const assignments = data.assignments.filter(a => sessions.some(s => s.assignmentId === a.id));
  const students = data.students.filter(student => assignments.some(a => a.studentId === student.id))
    .map(({ id, name, color, status }) => ({ id, name, color, status }));
  return { schemaVersion: 7, activeWorkoutsOnly: true, loggedIn: true, role: data.role, activeStudentId: data.activeStudentId,
    students, sessions, assignments, subscriptionEntries: [], systemExercises: data.systemExercises, customExercises: [] };
}

function sameProgress(a: WorkoutSession, b: WorkoutSession) {
  const ordered = (s: WorkoutSession) => [...s.results].sort((x, y) => x.exerciseId.localeCompare(y.exerciseId) || x.setNumber - y.setNumber);
  const canonical = (_key: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => x.localeCompare(y))) : value;
  return JSON.stringify([a.workoutSnapshot, ordered(a)], canonical) === JSON.stringify([b.workoutSnapshot, ordered(b)], canonical);
}

export function withWorkoutRecovery(remote: ReppyRepository, account: Account, storage: KeyValueStorage,
  online = () => navigator.onLine): ReppyRepository {
  const key = keyFor(account.id);
  let base: DemoState | undefined;
  let fresh: DemoState | undefined;
  let discard = false;
  let stored: string | null = null;
  let unavailable = false;
  const pending = new Map<string, WorkoutSession>();
  const checkBase = new Set<string>();

  function persist() {
    if (!base) return;
    try {
      // A late acknowledgement in one tab cannot erase a newer edit in another.
      if (storage.getItem(key) !== stored) { unavailable = true; return; }
      const contents = { state: base, pending: [...pending.values()] };
      // Another tab just reading the exact same baseline must not take
      // ownership away from the editor by changing only the timestamp.
      if (stored) {
        const saved = readRecovery({ getItem: () => stored }, account.id);
        if (saved && JSON.stringify(contents) === JSON.stringify({ state: saved.state, pending: saved.pending })) return;
      }
      let next = base.sessions.length ? JSON.stringify({ ...contents, savedAt: Date.now() }) : null;
      if (next) {
        try { storage.setItem(key, next); }
        catch (error) {
          // Prefer the pending workout if the catalog exceeds the storage quota.
          if (!base.systemExercises?.length || !(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error;
          next = JSON.stringify({ ...contents, state: { ...base, systemExercises: undefined }, savedAt: Date.now() });
          storage.setItem(key, next);
        }
      } else storage.removeItem(key);
      stored = next;
      unavailable = false;
    } catch { unavailable = true; }
  }

  return {
    ...remote,
    workoutRecovery: {
      get pending() { return [...pending.values()]; },
      get unavailable() { return unavailable; },
      stage(session, state) {
        if (session.completedAt || !base) return;
        if (!base.sessions.some(s => s.id === session.id)) {
          // A just-started session can receive input before its first reload.
          const context = activeWorkouts(state);
          base = { ...context, sessions: context.sessions.map(s => base!.sessions.find(b => b.id === s.id) ?? s) };
        }
        pending.set(session.id, session);
        persist();
      },
      discard() { discard = true; },
    },
    async load(options) {
      const initial = !base;
      // Capture the exact version before yielding. A server read can finish
      // after a different tab has staged a draft in the same storage slot.
      let raw: string | null = null;
      if (initial) {
        try { raw = storage.getItem(key); } catch { unavailable = true; }
      }
      const saved = initial ? readRecovery({ getItem: () => raw }, account.id) : null;
      let server: DemoState | undefined;
      try {
        if (!online()) throw offlineError();
        server = await remote.load(options);
      } catch (error) {
        if (!saved || saved.state.role !== account.role || !isTransientPersistenceError(error)) throw error;
      }
      const state = server ?? saved!.state;
      if (options?.accept && !options.accept()) return state;
      if (initial) {
        stored = raw;
        if (saved?.state.role === account.role) for (const draft of saved.pending) {
          pending.set(draft.id, draft);
          checkBase.add(draft.id);
        }
      }
      fresh = server;
      if (discard) {
        pending.clear();
        checkBase.clear();
        discard = false;
      }
      if (initial && saved && (!server || pending.size)) {
        base = saved.state;
        if (!server) for (const session of base.sessions) checkBase.add(session.id);
        // Keep the original editing baseline until the first replay has
        // compared it with a fresh server snapshot using the real repository.
        return { ...base, activeWorkoutsOnly: true, sessions: base.sessions.map(s => pending.get(s.id) ?? s) };
      }
      base = activeWorkouts(state);
      checkBase.clear();
      persist();
      return state;
    },
    async execute(command, state, options) {
      if (!online()) throw offlineError();
      if (!fresh) {
        const current = await remote.load(options);
        // A logout or an explicit discard can occur while refreshing the
        // offline baseline. Never start a new RPC for a disposed editor.
        if (options && !options.accept()) throw new DOMException('Синхронизация отменена.', 'AbortError');
        fresh = current;
      }
      if (command.type !== 'session.progress') return remote.execute!(command, state);
      const session = state.sessions.find(s => s.id === command.sessionId);
      if (!session || session.completedAt) return remote.execute!(command, state);
      let acknowledged = false;
      if (checkBase.has(session.id)) {
        const previous = base?.sessions.find(s => s.id === session.id);
        const current = fresh.sessions.find(s => s.id === session.id && s.assignmentId === session.assignmentId && s.studentId === session.studentId);
        if (!current || current.completedAt || !previous) throw new ReppyConflictError('Тренировка изменилась на другом устройстве.');
        acknowledged = sameProgress(current, session);
        if (!acknowledged && !sameProgress(previous, current)) throw new ReppyConflictError('Тренировка изменилась на другом устройстве.');
        checkBase.delete(session.id);
      }
      if (!acknowledged) await remote.execute!(command, state);
      if (base) base = { ...base, sessions: base.sessions.map(s => s.id === session.id ? session : s) };
      if (pending.get(session.id) === session) pending.delete(session.id);
      persist();
    },
  };
}

function offlineError() {
  return Object.assign(new Error('Нет сети. Подключись к интернету для синхронизации.'), { code: 'REPPY_NETWORK' });
}
