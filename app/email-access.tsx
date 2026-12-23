import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CodeVerificationError, EmailRateLimit, emailOtp, linkEmail } from './email-auth';
import { validEmail } from './email-session';
import { ActionButton, FormError, OneTimeCodeField, TextField } from './ui/controls';
import { Box, Form, Heading, Inline, PageTitle, Paragraph, Section, Strong } from './ui/elements';
import { dismissEmailOffer, emailOfferDismissed } from './ui-persistence';
import { resetTelegramRedirect } from './telegram-login';
import { resetTelegramCode } from './telegram-code';

export type EmailCompletion = (userId: string, name: string) => void;

type EmailAccessProps = {
  accountId?: string;
  header?: ReactNode;
  initialName?: string;
  onVerified?: EmailCompletion;
  beforeSend?: (email: string) => Promise<unknown>;
  children?: ReactNode;
};

const resendDelay = 60_000;
const codeLifetime = 600_000;

function countdown(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function EmailAccess({ accountId, header, initialName, onVerified, beforeSend, children }: EmailAccessProps) {
  const formId = useId();
  const [name, setName] = useState(initialName ?? '');
  const [input, setInput] = useState('');
  const [verify, setVerify] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | Error>('');
  const [busy, setBusy] = useState<'send' | 'verify' | 'recover'>();
  const [sent, setSent] = useState<{ email: string; at: number }>();
  const [limit, setLimit] = useState<{ email: string; until: number; verifying: boolean }>();
  const [now, setNow] = useState(Date.now);
  const field = useRef<HTMLInputElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const email = input.trim().toLowerCase();
  const expiresAt = sent?.email === email ? sent.at + codeLifetime : 0;
  const returning = expiresAt > now;
  const limitedUntil = limit?.email === email ? limit.until : 0;
  const resendAt = Math.max(limitedUntil, sent?.email === email ? sent.at + resendDelay : 0);
  const remaining = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const pause = limit?.verifying ? Math.max(0, Math.ceil((limitedUntil - now) / 1000)) : 0;
  const create = initialName !== undefined;
  const invalidCode = error instanceof CodeVerificationError && error.invalid;
  const nameError = !!error && !verify && create && Array.from(name.trim()).length < 2;
  const errorId = error ? formId + '-error' : undefined;

  useEffect(() => {
    // When the countdown ends only the ten-minute resume deadline needs a wake-up.
    if (!remaining && !returning) return;
    const delay = remaining ? 500 : Math.max(0, expiresAt - Date.now());
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [remaining, returning, expiresAt, now]);

  const submit = useCallback(async (token?: string) => {
    if (busy || (token && (token.length !== 6 || pause))) return;
    if (create && (Array.from(name.trim()).length < 2 || Array.from(name.trim()).length > 120)) {
      setError('Укажи имя длиной от 2 до 120 символов.');
      nameField.current?.focus();
      return;
    }
    if (!validEmail(email)) {
      setError('Проверь адрес электронной почты.');
      address.current?.focus();
      return;
    }
    setError('');
    if (!verify && returning && expiresAt > Date.now()) {
      setVerify(true);
      return;
    }
    if (!token && remaining) return;
    setBusy(token ? 'verify' : 'send');
    try {
      if (!token) await beforeSend?.(email);
      if (accountId) {
        if (await linkEmail(accountId, email, token)) return;
      } else {
        resetTelegramCode();
        resetTelegramRedirect();
        const userId = await emailOtp(email, create, token, () => setBusy('recover'));
        if (token && userId) onVerified?.(userId, name.trim());
      }
      if (!token) {
        const at = Date.now();
        setSent({ email, at });
        setLimit(undefined);
        setNow(at);
        setVerify(true);
        setCode('');
        field.current?.focus();
      }
    } catch (reason) {
      if (reason instanceof EmailRateLimit) {
        const at = Date.now();
        setLimit({ email, until: at + reason.seconds * 1000, verifying: !!token });
        setNow(at);
        return;
      }
      setError(reason instanceof Error ? reason : 'Не удалось выполнить запрос. Попробуй ещё раз.');
      if (reason instanceof CodeVerificationError && reason.invalid) {
        setCode('');
        field.current?.focus();
      }
    } finally {
      setBusy(undefined);
    }
  }, [busy, pause, create, name, email, verify, returning, expiresAt, remaining, beforeSend, accountId, onVerified]);

  return <>
    {verify ? !accountId && <PageTitle>Код из письма</PageTitle> : header}
    <Form className="auth-form" noValidate onSubmit={event => {
      event.preventDefault();
      if (!verify || code.length === 6) void submit(verify ? code : undefined);
    }}>
      {verify ? <>
        {accountId && <Heading>Код из письма</Heading>}
        <Paragraph className="auth-description" id={formId + '-destination'}>Отправили код на <Strong>{email}</Strong></Paragraph>
        <Box><OneTimeCodeField key="code" ref={field} id={formId + '-code'} label="Введи 6 цифр"
          className="text-input email-code" autoFocus required value={code} readOnly={!!busy}
          aria-invalid={invalidCode} aria-describedby={errorId ?? formId + '-destination'}
          onCode={digits => {
            setCode(digits);
            setError('');
            if (digits.length === 6) void submit(digits);
          }} /></Box>
      </> : <>
        {accountId && <Paragraph className="auth-description">Подтверди почту, чтобы входить в этот аккаунт по коду из письма.</Paragraph>}
        {create && <Box><TextField ref={nameField} id={formId + '-name'} label="Имя и фамилия" autoComplete="name" required maxLength={120}
          aria-invalid={nameError} aria-describedby={nameError ? errorId : undefined}
          value={name} readOnly={!!busy} onChange={event => { setName(event.target.value); setError(''); }} /></Box>}
        <Box><TextField key="email" ref={address} id={formId + '-address'} autoFocus={!!accountId || !!sent} label="Электронная почта" type="email" autoComplete="email" inputMode="email"
          autoCapitalize="none" spellCheck={false} required maxLength={254} placeholder="name@example.com"
          aria-invalid={!!error && !nameError && !validEmail(email)} aria-describedby={nameError ? undefined : errorId}
          value={input} readOnly={!!busy} onChange={event => { setInput(event.target.value); setNow(Date.now()); setError(''); }} /></Box>
      </>}
      {error && <FormError><Inline id={errorId}>{error instanceof Error ? error.message : error}</Inline></FormError>}
      {verify ? <>
        {busy && <Paragraph role="status" className="auth-description">{busy === 'recover' ? 'Проверяем вход…' : busy === 'verify' ? 'Проверяем…' : 'Отправляем…'}</Paragraph>}
        {pause ? <Paragraph className="form-error email-countdown" role="timer">Слишком много попыток. Проверить через {countdown(pause)}</Paragraph> : <>
          {!busy && code.length === 6 && <ActionButton type="submit">Проверить ещё раз</ActionButton>}
          {remaining ? <Paragraph className="auth-description email-countdown" role="timer">
            Запросить снова через {countdown(remaining)}
          </Paragraph> : <ActionButton variant="secondary" disabled={!!busy} onClick={() => void submit()}>Отправить ещё раз</ActionButton>}
        </>}
        <ActionButton variant="secondary" disabled={!!busy} onClick={() => { setVerify(false); setCode(''); setError(''); }}>Изменить почту</ActionButton>
      </> : remaining && !returning ? <Paragraph className="auth-description email-countdown" role="timer">
        Запросить снова через {countdown(remaining)}
      </Paragraph> : <ActionButton type="submit" disabled={!!busy || !email || (create && !name.trim())}>
        {busy ? 'Отправляем…' : returning ? 'Ввести код' : 'Получить код'}
      </ActionButton>}
      {children && (!verify || accountId) && <Box inert={!!busy}>{children}</Box>}
    </Form>
  </>;
}

export function ProfileEmail({ accountId, email, offer = false, online = true }: {
  accountId: string; email?: string; offer?: boolean; online?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(() => offer && emailOfferDismissed(accountId));
  if (email) {
    if (!open) return null;
    return offer ? <Section className="email-offer" role="status">
      <Box><Heading>Почта привязана</Heading><Paragraph>{email}</Paragraph></Box>
    </Section> : <Paragraph role="status" className="auth-description">Почта привязана</Paragraph>;
  }
  const form = <EmailAccess accountId={accountId}>
    <ActionButton variant="secondary" onClick={() => setOpen(false)}>Отмена</ActionButton>
  </EmailAccess>;
  if (!offer) return open ? form : <ActionButton variant="secondary" onClick={() => setOpen(true)}>Привязать почту</ActionButton>;
  if (dismissed || (!online && !open)) return null;
  return <Section className="email-offer" aria-label="Почта для входа">
    {open ? form : <>
      <Box>
        <Heading>Добавь почту для входа</Heading>
        <Paragraph>Тренировки и история сохранятся.</Paragraph>
      </Box>
      <Box className="email-offer-actions">
        <ActionButton size="medium" onClick={() => setOpen(true)}>Привязать почту</ActionButton>
        <ActionButton size="medium" variant="secondary" onClick={() => {
          dismissEmailOffer(accountId);
          setDismissed(true);
        }}>Позже</ActionButton>
      </Box>
    </>}
  </Section>;
}
