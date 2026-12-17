import { dateKey, workoutForRepeat, type DemoState } from './reppy-data.ts';
import { isDraftDateString, isWorkoutDraft, matchesWorkoutBaseline } from './ui-persistence.ts';
import type { KeyValueStorage } from './reppy-repository.ts';

type Transfer = { key: string; raw: string };
const planPrefix = 'reppy-ui:workout-draft:';
const formPrefix = 'reppy-ui:draft:';

// Old plans were scoped to a route only. Require a live relationship in
// this account, even for an authenticated trainer on a shared browser.
function matchesPlan(route: string, saved: unknown, data: DemoState) {
  if (data.role !== 'trainer') return false;
  const assignmentRoute = route.match(/^\/trainer\/assignments\/([^/]+)\/(edit|repeat)$/);
  const client = route.match(/^\/trainer\/clients\/([^/]+)\/assign\/(?:new|copy\/([^/]+))$/);
  const schedule = route.match(/^\/trainer\/schedule\/(\d{4}-\d{2}-\d{2})\/([^/]+)\/(?:new|copy\/([^/]+))$/);
  if (!assignmentRoute && !client && !schedule) return false;
  if (schedule && (!isDraftDateString(schedule[1]) || schedule[1] < dateKey())) return false;
  const sourceId = assignmentRoute?.[1] ?? client?.[2] ?? schedule?.[3];
  const source = data.assignments.find(a => a.id === sourceId);
  const studentId = client?.[1] ?? schedule?.[2] ?? source?.studentId;
  if (!studentId || !data.students.some(s => s.id === studentId && s.status === 'active') || (sourceId && source?.studentId !== studentId)) return false;
  const edit = assignmentRoute?.[2] === 'edit';
  if (edit && source?.status !== 'assigned') return false;
  const workout = source && (edit ? source.workoutSnapshot : workoutForRepeat(data, source));
  const baseline = JSON.stringify({
    name: workout?.name ?? '', scheduledFor: edit ? source?.scheduledFor : schedule?.[1] ?? dateKey(),
    scheduledTime: source?.scheduledTime ?? (assignmentRoute ? undefined : '18:00'),
    format: source?.format ?? 'in-person', exercises: workout?.exercises ?? [],
  });
  return matchesWorkoutBaseline(route, saved, baseline);
}

function target(key: string, entry: Record<string, unknown>, id: string, data: DemoState) {
  const value = entry.value;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Number.isFinite(entry.savedAt)) return;
  if (key.startsWith(planPrefix)) {
    const route = key.slice(planPrefix.length);
    if (isWorkoutDraft(value) && matchesPlan(route, entry.baseline, data)) {
      return planPrefix + id + ':' + route;
    }
  }
  if (!key.startsWith(formPrefix)) return;
  const form = key.slice(formPrefix.length);
  if (data.role === 'trainer' && form.startsWith('invite-student:' + id + ':') && 'name' in value && typeof value.name === 'string') {
    const student = form.split(':')[2];
    if (student === 'new' || data.students.some(s => s.id === student)) return key;
  }
  const feedback = 'feedback:' + id + ':' + data.role + ':';
  if (form.startsWith(feedback) && data.sessions.some(s => s.id === form.slice(feedback.length)) && 'comment' in value && typeof value.comment === 'string') return key;
  // Don't enqueue unreviewed notes, payments, reschedules or active workouts.
  // They remain available for manual review in the original file.
}

export function previewDrafts(file: string, accountId: string, data: DemoState, storage: KeyValueStorage) {
  const src = JSON.parse(file);
  if (src?.format !== 'reppy-pages-v1' || !Array.isArray(src.records) || !accountId || accountId === 'demo') {
    throw new Error('Не удалось прочитать файл черновиков REPPY.');
  }
  return previewRecords(src.records, accountId, data, storage);
}

// Before account scoping, plans on the current site also used route-only
// keys. Do not copy them until the trainer previews and confirms the move.
export function previewLocalPlans(accountId: string, data: DemoState, storage: Storage) {
  const records: Transfer[] = [];
  if (accountId && accountId !== 'demo' && data.role === 'trainer' && !data.activeWorkoutsOnly) {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(planPrefix + '/trainer/')) continue;
      const raw = storage.getItem(key);
      if (raw) records.push({ key, raw });
    }
  }
  // Never report the number of unrelated plans in a shared browser.
  return { items: previewRecords(records, accountId, data, storage).items, skipped: 0 };
}

function previewRecords(records: Transfer[], accountId: string, data: DemoState, storage: KeyValueStorage) {
  const items = new Map<string, Transfer>();
  for (const record of records) {
    if (typeof record?.key !== 'string' || typeof record.raw !== 'string') continue;
    let entry;
    try { entry = JSON.parse(record.raw); } catch { continue; }
    if (!entry || typeof entry !== 'object') continue;
    const key = target(record.key, entry, accountId, data);
    if (!key || items.has(key) || storage.getItem(key) !== null) continue;
    items.set(key, { key, raw: JSON.stringify({ ...entry, savedAt: Date.now() }) });
  }
  return { items: [...items.values()], skipped: records.length - items.size };
}

export function restoreDrafts(items: Transfer[], storage: KeyValueStorage) {
  let restored = 0;
  for (const { key, raw } of items) {
    if (storage.getItem(key) !== null) continue;
    storage.setItem(key, raw);
    restored++;
  }
  return restored;
}
