import { muscleGroups, type MuscleGroup, type TrainingFormat, type WorkoutExercise } from './reppy-data.ts';
import type { AppTheme } from './ui/app-shell';

const TRAINER_ALL_DAYS_PREFERENCE = 'reppy-ui:trainer-all-days';
const THEME_PREFERENCE = 'reppy-ui:theme';
const EMAIL_OFFER_DISMISSED = 'reppy-ui:email-offer-dismissed';
const LAST_ROUTE_PREFERENCE = 'reppy-ui:last-route';
const WORKOUT_DRAFT_PREFERENCE = 'reppy-ui:workout-draft';
const UI_DRAFT_PREFERENCE = 'reppy-ui:draft';
const UI_STATE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

export type WorkoutComposerDraft = {
  submissionId?: string;
  name: string;
  scheduledFor?: string;
  scheduledTime?: string;
  format: TrainingFormat;
  exercises: WorkoutExercise[];
};

type ExercisePickerDraft = {
  search: string;
  selectedMuscle: 'all' | MuscleGroup;
  customLoadMode: 'external' | 'bodyweight';
  customMeasureType: 'reps' | 'duration';
  customMuscleGroups?: MuscleGroup[];
  customEquipment?: string;
  editingExerciseId?: string | null;
  creatingCustom?: boolean;
  newName?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalText(value: unknown) {
  return value === undefined || typeof value === 'string';
}

function nonNegativeNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isMuscle(value: unknown): value is MuscleGroup {
  return muscleGroups.some(group => group === value);
}

export function isWorkoutExercise(value: unknown): value is WorkoutExercise {
  if (!isRecord(value)) return false;
  const video = value.instructionVideo;
  return typeof value.id === 'string' && value.id.length > 0
    && typeof value.exerciseId === 'string' && value.exerciseId.length > 0 && typeof value.name === 'string'
    && (value.loadMode === 'external' || value.loadMode === 'bodyweight')
    && (value.measureType === 'reps' || value.measureType === 'duration')
    && Array.isArray(value.plannedSets) && value.plannedSets.every(set => isRecord(set)
      && nonNegativeNumber(set.targetReps) && nonNegativeNumber(set.targetWeight))
    && (value.primaryMuscle === undefined || isMuscle(value.primaryMuscle))
    && (value.muscleGroups === undefined || (Array.isArray(value.muscleGroups) && value.muscleGroups.every(isMuscle)))
    && optionalText(value.equipment) && optionalText(value.coachNote) && optionalText(value.instructionText)
    && (video === undefined || (isRecord(video) && typeof video.id === 'string' && typeof video.name === 'string'
      && typeof video.mimeType === 'string' && typeof video.createdAt === 'string' && nonNegativeNumber(video.size)));
}

function isDraftDate(value: unknown) {
  if (value === undefined || value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isDraftDateString(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && isDraftDate(value);
}

export function isDraftTimeString(value: unknown): value is string {
  return typeof value === 'string' && (value === '' || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value));
}

export function isWorkoutDraft(value: unknown): value is WorkoutComposerDraft {
  if (!isRecord(value) || !Array.isArray(value.exercises) || !value.exercises.every(isWorkoutExercise)) return false;
  return (value.submissionId === undefined || (typeof value.submissionId === 'string' && /^[0-9a-f-]{36}$/i.test(value.submissionId)))
    && typeof value.name === 'string' && (value.format === 'in-person' || value.format === 'online')
    && isDraftDate(value.scheduledFor)
    && (value.scheduledTime === undefined || isDraftTimeString(value.scheduledTime))
    && new Set(value.exercises.map(exercise => exercise.id)).size === value.exercises.length;
}

function isPickerDraft(value: unknown): value is ExercisePickerDraft {
  return isRecord(value) && typeof value.search === 'string'
    && (value.selectedMuscle === 'all' || isMuscle(value.selectedMuscle))
    && (value.customLoadMode === 'external' || value.customLoadMode === 'bodyweight')
    && (value.customMeasureType === 'reps' || value.customMeasureType === 'duration')
    && (value.customMuscleGroups === undefined || (Array.isArray(value.customMuscleGroups) && value.customMuscleGroups.every(isMuscle)))
    && optionalText(value.customEquipment) && optionalText(value.newName)
    && (value.creatingCustom === undefined || typeof value.creatingCustom === 'boolean')
    && (value.editingExerciseId === undefined || value.editingExerciseId === null || typeof value.editingExerciseId === 'string');
}

type StoredWorkoutComposerDraft = {
  baseline: string;
  savedAt: number;
  value: WorkoutComposerDraft;
};

type StoredUiDraft<T> = {
  savedAt: number;
  value: T;
};

function storageKey(prefix: string, identity: string) {
  return `${prefix}:${identity}`;
}

export function emailOfferDismissed(accountId: string) {
  try {
    return window.localStorage.getItem(storageKey(EMAIL_OFFER_DISMISSED, accountId)) === 'true';
  } catch {
    return false;
  }
}

export function dismissEmailOffer(accountId: string) {
  try {
    window.localStorage.setItem(storageKey(EMAIL_OFFER_DISMISSED, accountId), 'true');
  } catch {
    // The card can still be dismissed in this view if storage is unavailable.
  }
}

export function loadAllDaysPreference() {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(TRAINER_ALL_DAYS_PREFERENCE) === 'true';
  } catch {
    return false;
  }
}

export function saveAllDaysPreference(value: boolean) {
  try {
    window.localStorage.setItem(TRAINER_ALL_DAYS_PREFERENCE, String(value));
  } catch {
    // The view still works when storage is unavailable (for example, in private mode).
  }
}

export function loadThemePreference(): AppTheme {
  if (typeof window === 'undefined') return 'dark';
  try {
    const value = window.localStorage.getItem(THEME_PREFERENCE);
    if (value === 'system') return 'system';
    return value === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function saveThemePreference(theme: AppTheme) {
  try {
    window.localStorage.setItem(THEME_PREFERENCE, theme);
  } catch {
    // Theme still changes for the current session when storage is unavailable.
  }
}

export function loadLastRoute(role: 'trainer' | 'student', identity: string) {
  try {
    const route = window.localStorage.getItem(storageKey(LAST_ROUTE_PREFERENCE, identity));
    const tabs = role === 'trainer' ? ['/trainer', '/trainer/calendar', '/trainer/clients', '/trainer/notes', '/trainer/profile'] : ['/student', '/student/calendar', '/student/notes', '/student/profile'];
    return route && tabs.includes(route) ? route : `/${role}`;
  } catch {
    return `/${role}`;
  }
}

export function saveLastRoute(path: string, identity: string) {
  if (!path.startsWith('/trainer') && !path.startsWith('/student')) return;
  try {
    window.localStorage.setItem(storageKey(LAST_ROUTE_PREFERENCE, identity), path);
  } catch {
    // The current URL still keeps the route while this WebView stays alive.
  }
}

export function matchesWorkoutBaseline(key: string, saved: unknown, baseline: string) {
  if (saved === baseline) return true;
  // Only these forms default to today's date. A new day must not discard
  // the trainer's selected date or relax checks for a changed assignment.
  if (typeof saved !== 'string' || !/(?:^|:)\/trainer\/(?:clients\/[^/]+\/assign\/(?:new|copy\/[^/]+)|assignments\/[^/]+\/repeat)$/.test(key)) return false;
  try {
    const previous = JSON.parse(saved);
    const current = JSON.parse(baseline);
    return isDraftDateString(previous.scheduledFor) && isDraftDateString(current.scheduledFor)
      && JSON.stringify({ ...previous, scheduledFor: current.scheduledFor }) === baseline;
  } catch { return false; }
}

export function loadWorkoutComposerDraft(key: string, baseline: string): WorkoutComposerDraft | null {
  try {
    const raw = window.localStorage.getItem(storageKey(WORKOUT_DRAFT_PREFERENCE, key));
    if (!raw) return null;
    const stored: unknown = JSON.parse(raw);
    if (!isRecord(stored) || !matchesWorkoutBaseline(key, stored.baseline, baseline) || typeof stored.savedAt !== 'number'
      || !Number.isFinite(stored.savedAt) || Date.now() - stored.savedAt > UI_STATE_MAX_AGE || !isWorkoutDraft(stored.value)) {
      clearWorkoutComposerDraft(key);
      return null;
    }
    return stored.value;
  } catch {
    clearWorkoutComposerDraft(key);
    return null;
  }
}

export function saveWorkoutComposerDraft(key: string, baseline: string, value: WorkoutComposerDraft) {
  try {
    const stored: StoredWorkoutComposerDraft = { baseline, savedAt: Date.now(), value };
    window.localStorage.setItem(storageKey(WORKOUT_DRAFT_PREFERENCE, key), JSON.stringify(stored));
  } catch {
    // Unsaved-navigation protection still works during the current WebView lifetime.
  }
}

export function clearWorkoutComposerDraft(key: string) {
  try {
    window.localStorage.removeItem(storageKey(WORKOUT_DRAFT_PREFERENCE, key));
    window.localStorage.removeItem(storageKey(`${WORKOUT_DRAFT_PREFERENCE}:picker`, key));
  } catch {
    // Ignore unavailable storage.
  }
}

export function loadUiDraft(key: string): Record<string, unknown> | null {
  try {
    const raw = window.localStorage.getItem(storageKey(UI_DRAFT_PREFERENCE, key));
    if (!raw) return null;
    const stored: unknown = JSON.parse(raw);
    if (!isRecord(stored) || typeof stored.savedAt !== 'number' || !Number.isFinite(stored.savedAt)
      || Date.now() - stored.savedAt > UI_STATE_MAX_AGE || !isRecord(stored.value)) {
      clearUiDraft(key);
      return null;
    }
    return stored.value;
  } catch {
    clearUiDraft(key);
    return null;
  }
}

export function saveUiDraft<T>(key: string, value: T) {
  try {
    const stored: StoredUiDraft<T> = { savedAt: Date.now(), value };
    window.localStorage.setItem(storageKey(UI_DRAFT_PREFERENCE, key), JSON.stringify(stored));
  } catch {
    // Drafts remain available until the current WebView is unloaded.
  }
}

// A successful request may finish after the user has already started another draft.
export function draftAcknowledgement(key: string) {
  const storage = storageKey(UI_DRAFT_PREFERENCE, key);
  try {
    const submitted = window.localStorage.getItem(storage);
    return () => {
      try {
        if (submitted && window.localStorage.getItem(storage) === submitted) clearUiDraft(key);
      } catch { /* Keep the draft if storage became unavailable. */ }
    };
  } catch {
    return () => undefined;
  }
}

export function clearUiDraft(key: string) {
  try {
    window.localStorage.removeItem(storageKey(UI_DRAFT_PREFERENCE, key));
  } catch {
    // Ignore unavailable storage.
  }
}

export function loadExercisePickerDraft(key: string): ExercisePickerDraft | null {
  const value = loadUiDraft(key);
  if (isPickerDraft(value)) return value;
  clearUiDraft(key);
  return null;
}

export function loadWorkoutPicker(key: string): string | 'start' | null {
  try {
    return window.localStorage.getItem(storageKey(`${WORKOUT_DRAFT_PREFERENCE}:picker`, key));
  } catch {
    return null;
  }
}

export function saveWorkoutPicker(key: string, value: string | 'start' | null) {
  try {
    const keyName = storageKey(`${WORKOUT_DRAFT_PREFERENCE}:picker`, key);
    if (value) window.localStorage.setItem(keyName, value);
    else window.localStorage.removeItem(keyName);
  } catch {
    // Ignore unavailable storage.
  }
}
