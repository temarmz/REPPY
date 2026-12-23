import { ListRow, Badge } from './ui/patterns';
import { Page, Section, Form, Paragraph, Box, Heading, Output, Inline } from './ui/elements';
import { useEffect, useRef, useState } from 'react';
import {
  dateKey,
  getExerciseSetPlans,
  makeId,
  workoutForRepeat,
  type DemoState,
  type Student,
  type Workout,
} from './reppy-data';
import Icon from './ui/icon';
import EmptyState from './ui/empty-state';
import { ActionButton, FormError, TextField, Button } from './ui/controls';
import { go, RELEASE_ROUTE_STATE_EVENT, useRoutePath } from './navigation';
import PageHeader from './route-page-header';
import { assignmentScheduleLabel, assignmentSortValue, formatScheduleDay } from './schedule-display';
import { clearUiDraft, loadUiDraft, saveUiDraft } from './ui-persistence';
import { invitationBaseUrl, invitationUrl } from './invitation-link';

const COPY = { createWorkout: 'Создать тренировку' };

function exercisePreview(workout?: Workout, withPlan = false) {
  if (!workout?.exercises.length) return 'Упражнения не добавлены';
  const preview = workout.exercises.slice(0, withPlan ? workout.exercises.length : 3).map((exercise) => withPlan ? exercise.name + ' · ' + getExerciseSetPlans(exercise).length + ' подх.' : exercise.name).join(' · ');
  return !withPlan && workout.exercises.length > 3 ? `${preview} · …` : preview;
}

export function InviteStudent({
  draftIdentity,
  onCreate,
  onInvite,
  existing,
}: {
  draftIdentity: string;
  onCreate: (student: Student) => void;
  onInvite?: (name: string, studentId?: string) => Promise<{ student: Student; token: string; expiresAt: string }>;
  existing?: Student;
}) {
  const route = useRoutePath();
  const draftKey = `invite-student:${draftIdentity}:${existing?.id ?? 'new'}`;
  const [name, setName] = useState(() => {
    const draft = loadUiDraft(draftKey);
    return existing?.name ?? (typeof draft?.name === 'string' ? draft.name : '');
  });
  const [created, setCreated] = useState<{ student: Student; token?: string; expiresAt?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const actions = useRef<HTMLDivElement>(null);
  const manualLink = useRef<HTMLDivElement>(null);
  const hasShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  useEffect(() => {
    if (!created) return;
    const target = error ? manualLink : actions;
    const frame = requestAnimationFrame(() => target.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [created, error]);
  const inviteUrl = created && typeof window !== 'undefined'
    ? created.token
      ? invitationUrl(created.token)
      : `${invitationBaseUrl()}#/invite/${created.student.id}/${encodeURIComponent(created.student.name)}`
    : '';

  useEffect(() => {
    if (created || !name.trim()) clearUiDraft(draftKey);
    else saveUiDraft(draftKey, { name });
  }, [created, draftKey, name]);

  const create = async () => {
    if (busy) return;
    const clean = name.trim();
    if (Array.from(clean).length < 2 || Array.from(clean).length > 120) {
      setError('Укажи имя длиной от 2 до 120 символов.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (onInvite) {
        setCreated(await onInvite(clean, existing?.id));
      } else {
        const student: Student = existing ?? { id: makeId('student'), name: clean, status: 'invited', color: 'orange' };
        if (!existing) onCreate(student);
        setCreated({ student });
      }
      // Never restore a previous student's link when opening a fresh invitation.
      window.dispatchEvent(new CustomEvent(RELEASE_ROUTE_STATE_EVENT, { detail: route }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось создать приглашение.');
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    setError('');
    if (!navigator.share) {
      setError('На этом устройстве отправка недоступна. Скопируй ссылку и отправь ученику.');
      return;
    }
    try {
      await navigator.share({ title: 'Приглашение в REPPY', url: inviteUrl });
    } catch (reason) {
      if (!(reason instanceof Error && reason.name === 'AbortError')) setError('Не удалось поделиться. Скопируй ссылку и отправь ученику.');
    }
  };

  const copy = async () => {
    setError('');
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
    } catch {
      setCopied(false);
      setError('Не удалось скопировать ссылку. Выдели её в поле выше и скопируй вручную.');
    }
  };

  return (
    <Page className="content-page narrow-page">
      <PageHeader back="/trainer/clients" eyebrow={created || existing ? undefined : 'Новый участник команды'} title={created ? 'ССЫЛКА ГОТОВА' : existing ? 'ССЫЛКА ПРИГЛАШЕНИЯ' : 'ПРИГЛАСИТЬ УЧЕНИКА'} />
      {!created ? (
        <Form className="form-card" onSubmit={event => { event.preventDefault(); void create(); }}>
          <TextField id="student-name" label="Имя ученика" readOnly={Boolean(existing)} disabled={busy} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="Например, Сергей" autoFocus={!existing} />
          <Paragraph className="field-hint">{existing ? 'Действующую ссылку можно отправить ещё раз. Если срок истёк, появится новая ссылка на 48 часов.' : 'Ссылка действует 48 часов. До принятия приглашения ученик будет в списке со статусом «Ожидает подключения».'}</Paragraph>
          {error && <FormError>{error}</FormError>}
          <ActionButton icon="arrow-right" disabled={busy || !name.trim()} type="submit">{busy ? 'Готовим…' : existing ? 'Получить ссылку' : 'Создать ссылку'}</ActionButton>
        </Form>
      ) : (
        <Section className="invite-ready">
          <Heading>{created.student.name} почти в команде</Heading>
          <Paragraph>Отправь ученику одноразовую ссылку{created.expiresAt ? `. Она действует до ${new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(created.expiresAt))}` : ''}.</Paragraph>
          <Box ref={actions} className="invite-actions">
            {hasShare && <ActionButton icon="arrow-up-right" onClick={share}>Поделиться</ActionButton>}
            <ActionButton variant={hasShare ? 'secondary' : 'primary'} icon={copied ? 'check' : 'copy'} onClick={copy}>{copied ? 'Ссылка скопирована' : 'Скопировать ссылку'}</ActionButton>
          </Box>
          <Box ref={manualLink} className="invite-link">
            <Output>{inviteUrl}</Output>
            {error && <FormError>{error}</FormError>}
          </Box>
          <ActionButton variant="secondary" icon="check" onClick={() => go('/trainer/clients')}>Готово</ActionButton>
        </Section>
      )}
    </Page>
  );
}

export function StudentWorkoutHistory({
  data,
  student,
  scheduledFor,
  backPath,
  routeBase,
}: {
  data: DemoState;
  student: Student;
  scheduledFor: string;
  backPath: string;
  routeBase: string;
}) {
  const [showAllHistory, setShowAllHistory] = useState(false);
  const previousAssignments = data.assignments
    .filter((assignment) => assignment.studentId === student.id)
    .sort((a, b) => {
      const aCompleted = a.status === 'completed' || data.sessions.some((session) => session.assignmentId === a.id && session.completedAt);
      const bCompleted = b.status === 'completed' || data.sessions.some((session) => session.assignmentId === b.id && session.completedAt);
      if (aCompleted !== bCompleted) return aCompleted ? -1 : 1;
      return assignmentSortValue(b).localeCompare(assignmentSortValue(a));
    });
  const [search, setSearch] = useState('');
  const visibleAssignments = search.trim()
    ? previousAssignments.filter(item => workoutForRepeat(data, item)?.name.toLowerCase().includes(search.trim().toLowerCase()))
    : showAllHistory ? previousAssignments : previousAssignments.slice(0, 8);

  return (
    <Page className="content-page workout-picker-page schedule-workout-picker-page">
      <PageHeader back={backPath} eyebrow={`${student.name} · ${formatScheduleDay(scheduledFor)}`} preserveEyebrowCase title="ВЫБРАТЬ ТРЕНИРОВКУ" />
      <Button className="list-primary-action" type="button" onClick={() => go(`${routeBase}/new`)}><Icon name="plus" /> {COPY.createWorkout}</Button>
      {previousAssignments.length ? (
        <>
        <TextField id="repeat-search" label="Поиск по названию" type="search" value={search} onChange={event => setSearch(event.target.value)} />
        {!visibleAssignments.length && <Paragraph>Ничего не найдено</Paragraph>}
        <Section className="workout-history-list schedule-history-list" aria-label={`Ранее назначенные тренировки ${student.name}`}>
          {visibleAssignments.map((assignment) => {
            const workout = workoutForRepeat(data, assignment);
            if (!workout) return null;
            const completed = assignment.status === 'completed' || data.sessions.some((session) => session.assignmentId === assignment.id && session.completedAt);
            const overdue = !completed && assignment.scheduledFor < dateKey();
            const statusLabel = completed ? 'Завершена' : overdue ? 'Не завершена' : 'Запланирована';
            return (
              <ListRow className="workout-history-row" key={assignment.id} type="button" onClick={() => go(`${routeBase}/copy/${assignment.id}`)}>
                <Inline className="history-copy-icon"><Icon name="copy" /></Inline>
                <Box><Heading>{workout.name}</Heading><Paragraph><Badge as="b" className={`history-status ${completed ? 'completed' : overdue ? 'overdue' : ''}`}>{statusLabel}</Badge>{assignmentScheduleLabel(assignment)} · {exercisePreview(workout, true)}</Paragraph></Box>
                <Icon name="chevron-right" />
              </ListRow>
            );
          })}
        </Section>
        {!search.trim() && previousAssignments.length > 8 && <ActionButton variant="secondary" className="history-show-more" onClick={() => setShowAllHistory((current) => !current)}>{showAllHistory ? 'Показать последние' : `Показать ещё ${previousAssignments.length - 8}`}</ActionButton>}
        </>
      ) : <EmptyState icon="history" title="Предыдущих тренировок нет" text="Создай первую тренировку для этого ученика — позже её можно будет повторять на новые даты." />}
    </Page>
  );
}
