import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CodeVerificationError, emailOtp, linkEmail } from './email-auth';
import { validEmail } from './email-session';
import { ActionButton, FormError, OneTimeCodeField, TextField } from './ui/controls';
import { Box, Form, Heading, Inline, Paragraph, Section, Strong } from './ui/elements';
import { dismissEmailOffer, emailOfferDismissed } from './ui-persistence';
import { resetTelegramRedirect } from './telegram-login';
import { resetTelegramCode } from './telegram-code';

export type EmailCompletion = (userId: string, name: string) => void;

type EmailAccessProps = {
  accountId?: string;
  initialName?: string;
  onVerified?: EmailCompletion;
  beforeSend?: () => Promise<unknown>;
  children?: ReactNode;
};

export function EmailAccess({ accountId, initialName, onVerified, beforeSend, children }: EmailAccessProps) {
  const formId = useId();
  const [name, setName] = useState(initialName ?? '');
  const [input, setInput] = useState('');
  const [verify, setVerify] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | Error>('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState({ email: '', until: 0 });
  const [remaining, setRemaining] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const email = input.trim().toLowerCase();
  const cooldown = email === sent.email ? remaining : 0;
  const create = initialName !== undefined;

  useEffect(() => {
    if (!sent.until) return;
    const timer = window.setInterval(() => {
      const seconds = Math.max(0, Math.ceil((sent.until - Date.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) window.clearInterval(timer);
    }, 500);
    return () => window.clearInterval(timer);
  }, [sent]);

  const submit = async (token?: string) => {
    if (busy || (token ? token.length !== 6 : cooldown > 0)) return;
    if (create && (Array.from(name.trim()).length < 2 || Array.from(name.trim()).length > 120)) {
      setError('Укажи имя длиной от 2 до 120 символов.');
      return;
    }
    if (!validEmail(email)) {
      setError('Проверь адрес электронной почты.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (!token) await beforeSend?.();
      if (accountId) {
        if (await linkEmail(accountId, email, token)) return;
      } else {
        resetTelegramCode();
        resetTelegramRedirect();
        const userId = await emailOtp(email, create, token);
        if (token && userId) onVerified?.(userId, name.trim());
      }
      if (!token) {
        setSent({ email, until: Date.now() + 60_000 });
        setRemaining(60);
        setVerify(true);
        setCode('');
        field.current?.focus();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason : 'Не удалось выполнить запрос. Попробуй ещё раз.');
      if (reason instanceof CodeVerificationError && reason.invalid) {
        field.current?.focus();
        field.current?.select();
      }
    } finally {
      setBusy(false);
    }
  };

  return <Form className="auth-form" noValidate onSubmit={event => {
    event.preventDefault();
    if (!verify || code.length === 6) void submit(verify ? code : undefined);
  }}>
    {verify ? <>
      <Paragraph className="auth-description">Отправили 6 цифр на <Strong>{email}</Strong></Paragraph>
      <Box><OneTimeCodeField key="code" ref={field} id={formId + '-code'} label="Код из письма"
        autoFocus required value={code} readOnly={busy} aria-invalid={error instanceof CodeVerificationError && error.invalid} aria-describedby={error ? formId + '-error' : undefined}
        onCode={digits => {
          setCode(digits);
          setError('');
          if (digits.length === 6) void submit(digits);
        }} /></Box>
    </> : <>
      {accountId && <Paragraph className="auth-description">Подтверди почту, чтобы входить в этот аккаунт по коду из письма.</Paragraph>}
      {create && <Box><TextField id="email-name" label="Имя и фамилия" autoComplete="name" required maxLength={120}
        value={name} disabled={busy} onChange={event => { setName(event.target.value); setError(''); }} /></Box>}
      <Box><TextField key="email" id={formId + '-address'} autoFocus={!!accountId} label="Электронная почта" type="email" autoComplete="email" inputMode="email"
        autoCapitalize="none" spellCheck={false} required maxLength={254} placeholder="name@example.com"
        value={input} disabled={busy} onChange={event => { setInput(event.target.value); setError(''); }} /></Box>
    </>}
    {error && <FormError><Inline id={formId + '-error'}>{error instanceof Error ? error.message : error}</Inline></FormError>}
    {verify ? <>
      {busy && <Paragraph role="status" className="auth-description">Подожди…</Paragraph>}
      {error instanceof CodeVerificationError && !error.invalid && <ActionButton type="submit">Проверить ещё раз</ActionButton>}
      <ActionButton variant="secondary" disabled={busy || cooldown > 0} onClick={() => void submit()}>
        {cooldown ? `Отправить повторно через ${cooldown} с` : 'Отправить повторно'}
      </ActionButton>
      <ActionButton variant="secondary" disabled={busy} onClick={() => { setVerify(false); setCode(''); setError(''); }}>Изменить почту</ActionButton>
    </> : <>
      <ActionButton type="submit" disabled={busy || !email || (create && !name.trim()) || cooldown > 0}>
        {busy ? 'Отправляем…' : cooldown ? `Получить код через ${cooldown} с` : 'Получить код'}
      </ActionButton>
      {cooldown > 0 && <ActionButton variant="secondary" disabled={busy} onClick={() => setVerify(true)}>Ввести код</ActionButton>}
    </>}
    {children && (!verify || accountId) && <Box inert={busy}>{children}</Box>}
  </Form>;
}

export function ProfileEmail({ accountId, offer = false, online = true }: { accountId: string; offer?: boolean; online?: boolean }) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(() => offer && emailOfferDismissed(accountId));
  const form = <EmailAccess accountId={accountId}>
    <ActionButton variant="secondary" onClick={() => setOpen(false)}>Отмена</ActionButton>
  </EmailAccess>;
  if (!offer) return open ? form : <ActionButton variant="secondary" onClick={() => setOpen(true)}>Привязать почту</ActionButton>;
  if (dismissed || (!online && !open)) return null;
  return <Section className="email-offer" aria-label="Почта для входа">
    {open ? form : <>
      <Box>
        <Heading>Добавь почту для входа</Heading>
        <Paragraph>Чтобы входить в REPPY по коду из письма.</Paragraph>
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
