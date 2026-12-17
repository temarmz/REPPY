import {
  createInitialState,
  migrateDemoState,
  type DemoState,
  type Student,
  type WorkoutSession,
} from './reppy-data.ts';
import type { ReppyCommand } from './reppy-commands.ts';

export const STORAGE_KEY = 'reppy-demo-v0';

export class ReppyConflictError extends Error {
  readonly code = 'REPPY_CONFLICT';

  constructor(message: string) {
    super(message);
    this.name = 'ReppyConflictError';
  }
}

export function isReppyConflictError(reason: unknown): reason is ReppyConflictError {
  return reason instanceof Error && (
    reason instanceof ReppyConflictError
    || (reason as Error & { code?: string }).code === 'REPPY_CONFLICT'
  );
}

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface ReppyRepository {
  workoutRecovery?: {
    readonly pending: WorkoutSession[];
    readonly unavailable: boolean;
    stage(session: WorkoutSession, state: DemoState): void;
    discard(): void;
  };
  load(options?: { accept?: () => boolean }): Promise<DemoState>;
  save(state: DemoState): Promise<void>;
  execute?(command: ReppyCommand, state: DemoState, options?: { accept: () => boolean }): Promise<void>;
  clear(): Promise<void>;
  subscribe?(onChange: () => void): () => void;
  createStudentInvitation?(name: string, studentId?: string): Promise<{
    student: Student;
    token: string;
    expiresAt: string;
  }>;
}

export function createLocalStorageRepository(
  storage: KeyValueStorage,
  key = STORAGE_KEY,
): ReppyRepository {
  return {
    async load() {
      const initial = createInitialState();
      const saved = storage.getItem(key);
      if (!saved) return initial;

      let parsed: DemoState;
      try {
        parsed = JSON.parse(saved) as DemoState;
      } catch {
        try {
          storage.removeItem(key);
        } catch {
          // Storage can be unavailable; the in-memory demo remains usable.
        }
        return initial;
      }
      const migrated = migrateDemoState(parsed);
      if ((parsed.schemaVersion ?? 0) < migrated.schemaVersion) {
        try { storage.setItem(key, JSON.stringify(migrated)); }
        catch { /* Keep the migrated data in memory when storage is read-only. */ }
      }
      return migrated;
    },

    async save(state) {
      storage.setItem(key, JSON.stringify(state));
    },

    async clear() {
      storage.removeItem(key);
    },
  };
}
