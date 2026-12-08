import { Field } from './ui/patterns';
import { Page, Section, Inline, Strong, Box, Small, Paragraph, Italic, Card, Fieldset, Legend } from './ui/elements';
import { ClearDraftAfterSave } from './draft-account';
import { useContext, useEffect, useMemo, useState } from 'react';
import {
  dateKey,
  type DemoState,
  type PaymentMethod,
  type Student,
  type SubscriptionEntry,
} from './reppy-data';
import Icon from './ui/icon';
import EmptyState from './ui/empty-state';
import { DatePickerField } from './ui/workout-schedule-fields';
import { ActionButton, FormError, Button, Input, Textarea } from './ui/controls';
import { subscriptionBalance, subscriptionEntriesFor, type PaymentInput } from './subscription-ledger';
import ConfirmationModal from './ui/confirmation-modal';
import { go, RELEASE_ROUTE_STATE_EVENT, useRoutePath } from './navigation';
import PageHeader from './route-page-header';
import { lessonWord, subscriptionBalanceLabel, subscriptionTone } from './workout-display';
import { clearUiDraft, isDraftDateString, loadUiDraft, saveUiDraft } from './ui-persistence';

function formatRubles(amount = 0) {
  return new Intl.NumberFormat('ru-RU').format(amount) + ' ₽';
}

function paymentMethodLabel(method?: PaymentMethod) {
  return method === 'transfer' ? 'перевод' : 'наличные';
}

function paymentDay(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : dateKey(new Date(value));
}

function formatSubscriptionDate(value: string) {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}

export function SubscriptionHistory({ data, student, onDelete }: { data: DemoState; student: Student; onDelete: () => void }) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const entries = subscriptionEntriesFor(data.subscriptionEntries, student.id);
  const balance = subscriptionBalance(data.subscriptionEntries, student.id);
  const hasEntries = entries.length > 0;
  const balanceAfter = new Map<string, number>();
  let runningBalance = 0;
  [...entries].reverse().forEach((entry) => {
    runningBalance += entry.lessonDelta;
    balanceAfter.set(entry.id, runningBalance);
  });
  return (
    <Page className="content-page narrow-page subscription-history-page">
      <PageHeader back={`/trainer/clients/${student.id}`} semanticBack eyebrow={student.name} title="ИСТОРИЯ АБОНЕМЕНТА" />
      <Section className={`subscription-history-summary ${subscriptionTone(balance, hasEntries)}`}>
        <Inline>ТЕКУЩИЙ БАЛАНС</Inline>
        <Strong>{subscriptionBalanceLabel(balance, hasEntries)}</Strong>
        <ActionButton icon="plus" onClick={() => go(`/trainer/clients/${student.id}/subscription/new`)}>Добавить пополнение</ActionButton>
      </Section>
      {entries.length ? <Section className="subscription-entry-list" aria-label="Операции абонемента">
        {entries.map((entry) => {
          const isPayment = entry.kind === 'payment';
          const title = isPayment
            ? `Пополнение на ${entry.lessonDelta} ${lessonWord(entry.lessonDelta)}`
            : entry.kind === 'session-refund'
              ? 'Возврат занятия'
              : 'Занятие списано';
          const detail = isPayment
            ? `${formatRubles(entry.amountRub)} · ${paymentMethodLabel(entry.paymentMethod)}`
            : entry.workoutName ?? 'Тренировка';
          const content = <>
            <Inline className={`subscription-entry-delta ${entry.lessonDelta > 0 ? 'positive' : 'negative'}`}>{entry.lessonDelta > 0 ? '+' : ''}{entry.lessonDelta}</Inline>
            <Box><Strong>{title}</Strong><Small>{detail} · {formatSubscriptionDate(entry.occurredAt)}</Small>{entry.comment && <Paragraph>{entry.comment}</Paragraph>}<Italic>Баланс после операции: {balanceAfter.get(entry.id)}</Italic></Box>
            {isPayment && <Icon name="edit" />}
          </>;
          return isPayment
            ? <Button key={entry.id} type="button" onClick={() => go(`/trainer/clients/${student.id}/subscription/payments/${entry.id}`)}>{content}</Button>
            : <Card key={entry.id}>{content}</Card>;
        })}
      </Section> : <EmptyState icon="history" title="История пока пуста" text="Добавь первое пополнение абонемента." />}
      {entries.length > 0 && <Section className="subscription-danger-zone" aria-label="Удаление абонемента">
        <Box><Strong>Удаление абонемента</Strong><Small>Тренировки и результаты ученика останутся на месте.</Small></Box>
        <ActionButton variant="danger" icon="trash" onClick={() => setDeleteOpen(true)}>Удалить полностью</ActionButton>
      </Section>}
      {deleteOpen && <ConfirmationModal
        title="Удалить абонемент полностью?"
        text="Баланс и вся история оплат, списаний и возвратов будут удалены. Тренировки и их результаты сохранятся."
        confirmLabel="Удалить абонемент"
        danger
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => {
          setDeleteOpen(false);
          onDelete();
        }}
      />}
    </Page>
  );
}

export function SubscriptionPaymentForm({
  draftIdentity,
  student,
  initial,
  defaults,
  onSave,
  onDelete,
}: {
  draftIdentity: string;
  student: Student;
  initial?: SubscriptionEntry;
  defaults?: SubscriptionEntry;
  onSave: (input: PaymentInput) => void;
  onDelete?: () => void;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const route = useRoutePath();
  const clearAfterSave = useContext(ClearDraftAfterSave);
  const [baseline, setBaseline] = useState(initial);
  const source = baseline ?? defaults;
  const paymentChanged = Boolean(initial && baseline && (initial.revision !== baseline.revision || initial.updatedAt !== baseline.updatedAt));
  const draftKey = `subscription:${draftIdentity}:${student.id}:${initial?.id ?? 'new'}`;
  const paymentBaseline = baseline?.revision ?? baseline?.updatedAt ?? baseline?.createdAt;
  const [restoredDraft] = useState(() => {
    const draft = loadUiDraft(draftKey);
    return initial && draft?.paymentBaseline !== paymentBaseline ? null : draft;
  });
  const initialValues = useMemo(() => ({
    lessons: String(source?.lessonDelta ?? 8),
    amountRub: String(source?.amountRub ?? 11400),
    paymentMethod: source?.paymentMethod ?? 'cash' as PaymentMethod,
    occurredAt: baseline?.occurredAt ? paymentDay(baseline.occurredAt) : dateKey(),
    comment: baseline?.comment ?? '',
  }), [baseline, source?.lessonDelta, source?.amountRub, source?.paymentMethod]);
  const [lessons, setLessons] = useState(typeof restoredDraft?.lessons === 'string' ? restoredDraft.lessons : initialValues.lessons);
  const [amountRub, setAmountRub] = useState(typeof restoredDraft?.amountRub === 'string' ? restoredDraft.amountRub : initialValues.amountRub);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(restoredDraft?.paymentMethod === 'cash' || restoredDraft?.paymentMethod === 'transfer' ? restoredDraft.paymentMethod : initialValues.paymentMethod);
  const [occurredAt, setOccurredAt] = useState(isDraftDateString(restoredDraft?.occurredAt) ? restoredDraft.occurredAt : initialValues.occurredAt);
  const [comment, setComment] = useState(typeof restoredDraft?.comment === 'string' ? restoredDraft.comment : initialValues.comment);
  const [error, setError] = useState('');

  useEffect(() => {
    const current = JSON.stringify({ lessons, amountRub, paymentMethod, occurredAt, comment });
    if (current === JSON.stringify(initialValues)) clearUiDraft(draftKey);
    else saveUiDraft(draftKey, { lessons, amountRub, paymentMethod, occurredAt, comment, paymentBaseline });
  }, [amountRub, comment, draftKey, initialValues, lessons, occurredAt, paymentMethod, paymentBaseline]);

  const loadLatest = () => {
    if (!initial) return;
    setBaseline(initial); setLessons(String(initial.lessonDelta)); setAmountRub(String(initial.amountRub ?? 0));
    setPaymentMethod(initial.paymentMethod ?? 'cash'); setOccurredAt(paymentDay(initial.occurredAt));
    setComment(initial.comment ?? ''); setError(''); clearUiDraft(draftKey);
  };
  const save = () => {
    if (paymentChanged) return setError('Платёж изменён в другом клиенте. Загрузи актуальное пополнение перед сохранением.');
    const parsedLessons = Number(lessons);
    const parsedAmount = /^\d{1,10}([.,]\d{1,2})?$/.test(amountRub.trim()) ? Number(amountRub.replace(',', '.')) : NaN;
    if (!Number.isInteger(parsedLessons) || parsedLessons <= 0) return setError('Укажи целое количество занятий больше нуля.');
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) return setError('Укажи корректную стоимость.');
    if (!occurredAt) return setError('Укажи дату оплаты.');
    clearAfterSave(draftKey);
    window.dispatchEvent(new CustomEvent(RELEASE_ROUTE_STATE_EVENT, { detail: route }));
    onSave({ expectedRevision: baseline?.revision, lessons: parsedLessons, amountRub: parsedAmount, paymentMethod, occurredAt, comment });
  };
  return (
    <Page className="content-page narrow-page subscription-payment-page">
      <PageHeader back={initial ? `/trainer/clients/${student.id}/subscription` : `/trainer/clients/${student.id}`} semanticBack eyebrow={student.name} title={initial ? 'ИСПРАВИТЬ ПОПОЛНЕНИЕ' : 'ДОБАВИТЬ АБОНЕМЕНТ'} />
      <Section className="subscription-payment-form">
        <Box className="subscription-form-grid">
          <Field label={<>Количество занятий</>} ><Input type="number" min="1" step="1" inputMode="numeric" value={lessons} onChange={(event) => { setLessons(event.target.value); setError(''); }} /></Field>
          <Field label={<>Стоимость, ₽</>} ><Input type="text" inputMode="decimal" value={amountRub} onChange={(event) => { setAmountRub(event.target.value); setError(''); }} /></Field>
        </Box>
        <Fieldset className="payment-method-field">
          <Legend>Способ оплаты</Legend>
          <Box>
            <Button type="button" className={paymentMethod === 'cash' ? 'selected' : ''} aria-pressed={paymentMethod === 'cash'} onClick={() => setPaymentMethod('cash')}><Icon name={paymentMethod === 'cash' ? 'check' : 'circle'} /> Наличные</Button>
            <Button type="button" className={paymentMethod === 'transfer' ? 'selected' : ''} aria-pressed={paymentMethod === 'transfer'} onClick={() => setPaymentMethod('transfer')}><Icon name={paymentMethod === 'transfer' ? 'check' : 'circle'} /> Перевод</Button>
          </Box>
        </Fieldset>
        <DatePickerField label="Дата оплаты" value={occurredAt} onChange={(value) => { setOccurredAt(value); setError(''); }} />
        <Field label={<>Комментарий <Small>необязательно</Small></>} ><Textarea maxLength={240} value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Например: второе пополнение за месяц" /><Italic>{comment.length}/240</Italic></Field>
        {paymentChanged && <><FormError>Платёж изменён в другом клиенте. Локальные изменения ещё не сохранены.</FormError><ActionButton variant="secondary" icon="history" onClick={loadLatest}>Загрузить актуальное пополнение</ActionButton></>}
        {error && <FormError>{error}</FormError>}
        <ActionButton icon="check" onClick={save}>{initial ? 'Сохранить изменения' : 'Добавить пополнение'}</ActionButton>
        {initial && onDelete && <ActionButton variant="danger" icon="trash" onClick={() => setDeleteOpen(true)}>Удалить это пополнение</ActionButton>}
      </Section>
      {deleteOpen && <ConfirmationModal
        title="Удалить пополнение?"
        text="Операция исчезнет из истории, а баланс будет пересчитан. Списания тренировок сохранятся."
        confirmLabel="Удалить пополнение"
        danger
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => {
          clearUiDraft(draftKey);
          setDeleteOpen(false);
          onDelete?.();
        }}
      />}
    </Page>
  );
}
