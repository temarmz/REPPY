import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createInitialState, type DemoState, type Student } from './reppy-data';
import { applyReppyCommand, type ReppyCommand } from './reppy-commands';
import { isReppyConflictError, type ReppyRepository } from './reppy-repository';
import { createBrowserRepository } from './browser-repository.ts';
import { draftAcknowledgement } from './ui-persistence';
import { createPersistenceQueue } from './persistence-queue';

export type PersistencePhase = 'loading' | 'idle' | 'saving' | 'error';
type RepositoryLifetime = { repository: ReppyRepository };

type ReppyDataController = {
  data: DemoState;
  hydrated: boolean;
  persistencePhase: PersistencePhase;
  persistenceError: Error | null;
  persistenceConflict: boolean;
  clearAfterSave: (key: string) => void;
  retryPersistence: () => void;
  reloadCurrentData: () => void;
  reset: () => void;
  createStudentInvitation: ((name: string, studentId?: string) => Promise<{ student: Student; token: string; expiresAt: string }>) | null;
  dispatch: (command: ReppyCommand) => void;
  setData: Dispatch<SetStateAction<DemoState>>;
};

function toError(reason: unknown) {
  return reason instanceof Error ? reason : new Error('Не удалось обратиться к хранилищу данных.');
}

export function useReppyData(
  requestedRepository?: ReppyRepository | null,
): ReppyDataController {
  const [browserRepository] = useState(createBrowserRepository);
  const repository = requestedRepository ?? browserRepository;
  const [data, setData] = useState<DemoState>(() => createInitialState());
  const [persistencePhase, setPersistencePhase] = useState<PersistencePhase>('loading');
  const [persistenceError, setPersistenceError] = useState<Error | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saveAttempt, setSaveAttempt] = useState(0);
  const [reloadAttempt, setReloadAttempt] = useState(0);
  const lifetime = useMemo(() => ({ repository, loadAttempt }), [repository, loadAttempt]);
  const [loadedLifetime, setLoadedLifetime] = useState<RepositoryLifetime | null>(null);
  const hydrated = loadedLifetime === lifetime;
  const pendingDrafts = useRef(new Map<string, () => void>());
  const clearAfterSave = useCallback((key: string) => {
    pendingDrafts.current.set(key, draftAcknowledgement(key));
  }, []);
  const acknowledgeDrafts = useCallback(() => {
    pendingDrafts.current.forEach(clear => clear());
    pendingDrafts.current.clear();
  }, []);
  const dataRef = useRef(data);
  const loadedSnapshotRef = useRef<DemoState | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveVersionRef = useRef(0);
  const refreshSequenceRef = useRef(0);
  const remoteQueueRef = useRef<ReturnType<typeof createPersistenceQueue> | null>(null);
  const repositoryLifetimeRef = useRef<RepositoryLifetime | null>(null);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  useEffect(() => {
    if (!repository.execute) return;
    const protectPendingCommands = (event: BeforeUnloadEvent) => {
      if (!remoteQueueRef.current?.pendingCount) return;
      remoteQueueRef.current.flush();
      event.preventDefault();
      event.returnValue = '';
    };
    const flushOnHide = () => { if (document.visibilityState === 'hidden') remoteQueueRef.current?.flush(); };
    window.addEventListener('beforeunload', protectPendingCommands);
    document.addEventListener('visibilitychange', flushOnHide);
    return () => {
      window.removeEventListener('beforeunload', protectPendingCommands);
      document.removeEventListener('visibilitychange', flushOnHide);
    };
  }, [repository]);

  useEffect(() => {
    let cancelled = false;
    const drafts = pendingDrafts.current;
    repositoryLifetimeRef.current = lifetime;
    const queue = repository.execute ? createPersistenceQueue(repository, (phase, error) => {
      if (cancelled) return;
      setPersistenceError(error ?? null);
      setPersistencePhase(phase);
      if (phase === 'idle') {
        acknowledgeDrafts();
        setReloadAttempt(current => current + 1);
      }
    }) : null;
    remoteQueueRef.current = queue;

    void (queue ? queue.load() : repository.load())
      .then((nextData) => {
        if (cancelled) return;
        dataRef.current = nextData;
        loadedSnapshotRef.current = nextData;
        setData(nextData);
        setLoadedLifetime(lifetime);
        setPersistenceError(null);
        setPersistencePhase('idle');
        for (const draft of repository.workoutRecovery?.pending ?? []) {
          queue?.enqueue({ type: 'session.progress', sessionId: draft.id,
            workoutSnapshot: draft.workoutSnapshot, results: draft.results }, nextData);
        }
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setPersistenceError(toError(reason));
        setPersistencePhase('error');
      });

    return () => {
      cancelled = true;
      if (repositoryLifetimeRef.current === lifetime) repositoryLifetimeRef.current = null;
      drafts.clear();
      queue?.dispose();
      if (remoteQueueRef.current === queue) remoteQueueRef.current = null;
    };
  }, [acknowledgeDrafts, lifetime, repository]);

  useEffect(() => {
    if (!hydrated || !repository.subscribe) return;
    let cancelled = false;
    let refreshTimer: number | undefined;

    const refresh = () => {
      const sequence = ++refreshSequenceRef.current;
      const expectedSaveVersion = saveVersionRef.current;
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        const queue = remoteQueueRef.current;
        const refreshRequest = queue ? queue.load(() => expectedSaveVersion === saveVersionRef.current) : saveQueueRef.current
          .catch(() => undefined)
          .then(() => repository.load());
        if (!queue) saveQueueRef.current = refreshRequest.then(() => undefined);
        void refreshRequest
          .then((nextData) => {
            if (cancelled || sequence !== refreshSequenceRef.current) return;
            if (expectedSaveVersion !== saveVersionRef.current) return;
            if (remoteQueueRef.current?.pendingCount) return;
            dataRef.current = nextData;
            setData(nextData);
            setPersistenceError(null);
            setPersistencePhase('idle');
          })
          .catch(() => {
            // Realtime reconnects automatically. Keep the last confirmed state until
            // another database event arrives instead of replacing it with partial data.
          });
      }, 350);
    };
    const unsubscribe = repository.subscribe(refresh);
    window.addEventListener('online', refresh);

    return () => {
      cancelled = true;
      window.removeEventListener('online', refresh);
      refreshSequenceRef.current += 1;
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      unsubscribe();
    };
  }, [hydrated, repository]);

  useEffect(() => {
    if (!hydrated) return;
    if (repository.execute) return;
    let cancelled = false;
    const snapshot = data;
    if (snapshot === loadedSnapshotRef.current && saveAttempt === 0) return;
    const version = ++saveVersionRef.current;

    const request = saveQueueRef.current
      .catch(() => undefined)
      .then(() => {
        if (!cancelled && version === saveVersionRef.current) {
          setPersistenceError(null);
          setPersistencePhase('saving');
        }
        return repository.save(snapshot);
      });
    saveQueueRef.current = request;

    void request
      .then(() => {
        if (cancelled || version !== saveVersionRef.current) return;
        acknowledgeDrafts();
        setPersistenceError(null);
        setPersistencePhase('idle');
      })
      .catch((reason: unknown) => {
        if (cancelled || version !== saveVersionRef.current) return;
        setPersistenceError(toError(reason));
        setPersistencePhase('error');
      });

    return () => {
      cancelled = true;
    };
  }, [acknowledgeDrafts, data, hydrated, repository, saveAttempt]);

  useEffect(() => {
    if (!hydrated || persistencePhase !== 'error' || isReppyConflictError(persistenceError)) return;
    if (repository.execute) {
      const resume = () => remoteQueueRef.current?.resume();
      const visible = () => { if (document.visibilityState === 'visible') resume(); };
      window.addEventListener('online', resume);
      window.addEventListener('focus', resume);
      document.addEventListener('visibilitychange', visible);
      return () => {
        window.removeEventListener('online', resume);
        window.removeEventListener('focus', resume);
        document.removeEventListener('visibilitychange', visible);
      };
    }
    if (navigator.onLine) return;
    const retryWhenOnline = () => setSaveAttempt((current) => current + 1);
    window.addEventListener('online', retryWhenOnline, { once: true });
    return () => window.removeEventListener('online', retryWhenOnline);
  }, [hydrated, persistenceError, persistencePhase, repository]);

  useEffect(() => {
    if (!hydrated || reloadAttempt === 0) return;
    let cancelled = false;
    const version = saveVersionRef.current;
    const queue = remoteQueueRef.current;
    const request = queue ? queue.load(() => version === saveVersionRef.current) : saveQueueRef.current
      .catch(() => undefined)
      .then(() => repository.load());
    if (!queue) saveQueueRef.current = request.then(() => undefined);
    void request
      .then((nextData) => {
        if (cancelled) return;
        if (version !== saveVersionRef.current) {
          setReloadAttempt((current) => current + 1);
          return;
        }
        if (remoteQueueRef.current?.pendingCount) return;
        dataRef.current = nextData;
        setData(nextData);
        setPersistenceError(null);
        setPersistencePhase('idle');
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setPersistenceError(toError(reason));
        setPersistencePhase('error');
      });
    return () => {
      cancelled = true;
    };
  }, [hydrated, reloadAttempt, repository]);

  const retryPersistence = useCallback(() => {
    if (hydrated) {
      if (repository.execute) {
        if (remoteQueueRef.current?.pendingCount) remoteQueueRef.current.retry();
        else { setPersistencePhase('loading'); setReloadAttempt((current) => current + 1); }
        return;
      }
      setSaveAttempt((current) => current + 1);
      return;
    }
    setPersistenceError(null);
    setPersistencePhase('loading');
    setLoadAttempt((current) => current + 1);
  }, [hydrated, repository]);

  const dispatch = useCallback((command: ReppyCommand) => {
    // Async work from a disposed screen must not enter another account's lane,
    // even when the same repository object has since been opened again.
    if (!loadedLifetime || loadedLifetime !== repositoryLifetimeRef.current || loadedLifetime.repository !== repository) return;
    const nextData = applyReppyCommand(dataRef.current, command);
    if (command.type === 'session.progress') {
      const session = nextData.sessions.find(s => s.id === command.sessionId);
      if (session) repository.workoutRecovery?.stage(session, dataRef.current);
    }
    if (!repository.execute && nextData !== dataRef.current) setPersistencePhase('saving');
    dataRef.current = nextData;
    setData(nextData);
    if (!repository.execute) return;
    saveVersionRef.current += 1;
    remoteQueueRef.current?.enqueue(command, nextData);
  }, [loadedLifetime, repository]);

  const reset = useCallback(() => {
    const initial = createInitialState();
    pendingDrafts.current.clear();
    remoteQueueRef.current?.discard();
    dataRef.current = initial;
    setData(initial);
    setPersistenceError(null);
  }, []);

  const reloadCurrentData = useCallback(() => {
    pendingDrafts.current.clear();
    remoteQueueRef.current?.discard();
    repository.workoutRecovery?.discard();
    setPersistenceError(null);
    setPersistencePhase('loading');
    setReloadAttempt((current) => current + 1);
  }, [repository]);

  const createStudentInvitation = useCallback(async (name: string, studentId?: string) => {
    if (!repository.createStudentInvitation) throw new Error('Приглашения доступны только в аккаунте тренера.');
    const lifetime = repositoryLifetimeRef.current;
    if (lifetime?.repository !== repository) throw new DOMException('Аккаунт изменился. Повтори действие в текущем аккаунте.', 'AbortError');
    const invitation = await repository.createStudentInvitation(name, studentId);
    if (repositoryLifetimeRef.current !== lifetime) throw new DOMException('Аккаунт изменился. Повтори действие в текущем аккаунте.', 'AbortError');
    // This confirmed RPC bypasses the command queue, so invalidate older reads too.
    saveVersionRef.current += 1;
    const nextData = studentId ? dataRef.current : applyReppyCommand(dataRef.current, { type: 'student.create', student: invitation.student });
    dataRef.current = nextData;
    setData(nextData);
    return invitation;
  }, [repository]);

  return {
    data,
    hydrated,
    persistencePhase,
    persistenceError,
    persistenceConflict: isReppyConflictError(persistenceError),
    clearAfterSave,
    retryPersistence,
    reloadCurrentData,
    reset,
    createStudentInvitation: repository.createStudentInvitation ? createStudentInvitation : null,
    dispatch,
    setData,
  };
}
