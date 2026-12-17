import { dateKey, formatCalendarDay, type Assignment, type WorkoutSession } from './reppy-data';

export function planDayParts(value: string) {
  const date = new Date(`${value}T12:00:00`);
  const monthWithDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' })
    .formatToParts(date)
    .find((part) => part.type === 'month')?.value ?? '';
  return {
    day: new Intl.DateTimeFormat('ru-RU', { day: '2-digit' }).format(date),
    month: monthWithDay,
    weekday: new Intl.DateTimeFormat('ru-RU', { weekday: 'long' }).format(date),
  };
}

export function formatScheduleDay(value: string) {
  const date = new Date(`${value}T12:00:00`);
  const formatted = new Intl.DateTimeFormat('ru-RU', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  }).format(date).replace(/\s*г\.$/, '');
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

export function isScheduleDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00`);
  return !Number.isNaN(parsed.getTime()) && dateKey(parsed) === value && value >= dateKey();
}

// Requested dates and times are wall-clock values in the assignment's
// time zone. Demo assignments use the device's current zone.
export function scheduleMinute(timeZone?: string, now = new Date()) {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en', { ...options, timeZone });
  } catch {
    formatter = new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' });
  }
  const parts = Object.fromEntries(formatter.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function dateAfter(value: string, days: number) {
  const next = new Date(`${value}T12:00:00`);
  next.setDate(next.getDate() + days);
  return dateKey(next);
}

export function assignmentSortValue(assignment: Assignment) {
  return `${assignment.scheduledFor} ${assignment.scheduledTime || '24:00'} ${assignment.id}`;
}

export function assignmentTimeLabel(assignment: Assignment) {
  return assignment.format === 'online' ? 'Онлайн' : assignment.scheduledTime ?? 'Без времени';
}

export function assignmentScheduleLabel(assignment: Assignment) {
  return `${formatCalendarDay(assignment.scheduledFor)} · ${assignmentTimeLabel(assignment)}`;
}

function resultDay(date: Date) {
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'long', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  }).format(date).replace(/\s*г\.$/, '');
}

export function plannedStartLabel(assignment: Assignment) {
  const label = assignment.format === 'online' ? 'По плану' : 'Начало по плану';
  return `${label} · ${resultDay(new Date(assignment.scheduledFor + 'T12:00:00'))} · ${assignmentTimeLabel(assignment)}`;
}

export function actualStartLabel(startedAt: string) {
  const date = new Date(startedAt);
  const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(date);
  return `Фактическое начало · ${resultDay(date)} · ${time}`;
}

export function assignmentDateTime(assignment: Assignment) {
  return assignment.scheduledTime ? `${assignment.scheduledFor}T${assignment.scheduledTime}` : assignment.scheduledFor;
}

export function assignmentStatusLabel(assignment: Assignment, sessions: WorkoutSession[], today = dateKey()) {
  if (assignment.status === 'completed' || sessions.some((session) => session.assignmentId === assignment.id && session.completedAt)) return 'Завершённая тренировка';
  if (sessions.some((session) => session.assignmentId === assignment.id && !session.completedAt)) return 'Незавершённая тренировка';
  if (assignment.scheduledFor < today) return 'Не начата · назначенный день прошёл';
  if (assignment.scheduledFor === today) return 'Тренировка сегодня';
  return 'Предстоящая тренировка';
}
