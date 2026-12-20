import { UI_ASSETS } from './ui/assets';
import { Image, Page, Section, Paragraph, PageTitle, Box, Form, Inline } from './ui/elements';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import EmptyState from './ui/empty-state';
import { phoneAuthEnabled } from './supabase-client';
import { InvitationUnavailable, phoneOtp } from './reppy-auth';
import type { AuthProfile, InvitationPreview } from './reppy-auth';
import type { PendingTelegramRegistration } from './telegram-login';
import { hasTelegramRedirectCallback, resetTelegramRedirect, telegramCodeOnly, telegramRedirectError } from './telegram-login';
import { isAppleMobile, markTelegramCodeOpened, pendingTelegramCode, prepareTelegramCode, resetTelegramCode, signInWithTelegramCode, telegramCodeAvailable } from './telegram-code';
import { ActionButton, Button, FormError, OneTimeCodeField, TextField } from './ui/controls';
import { EmailAccess, type EmailCompletion } from './email-access';
import { extractInvitationToken } from './invitation-link';
import { go } from './navigation';
import { LoadingScreen } from './onboarding-screens';

function AuthBrand({ onHome }: { onHome?: () => void }) {
  const logo = <Image className="auth-logo" src={UI_ASSETS.wordmark} alt="REPPY" />;
  return onHome ? <Button className="brand-button" aria-label="На главную" onClick={onHome}>{logo}</Button> : logo;
}

function readableAuthError(reason: unknown) {
  const message = reason instanceof Error ? reason.message : 'Не удалось выполнить запрос.';
  const normalized = message.toLowerCase();
  if (normalized.includes('invitation is not available: expired')) return 'Срок действия приглашения истёк. Попроси тренера создать новую ссылку.';
  if (normalized.includes('invitation is not available: revoked')) return 'Тренер отозвал это приглашение. Попроси новую ссылку.';
  if (normalized.includes('invitation is not available: used')) return 'Это приглашение уже использовано. Войди в свой аккаунт.';
  if (normalized.includes('invitation is not available')) return 'Приглашение недействительно или уже использовано.';
  if (normalized.includes('relationship already exists')) return 'Этот тренер уже связан с твоим аккаунтом.';
  if (normalized.includes('not a student')) return 'Приглашение можно принять только в аккаунте ученика.';
  if (/failed to fetch|networkerror|load failed|Сервер долго не отвечает/i.test(message)) return 'Проверь соединение и попробуй ещё раз.';
  return message;
}

export function PhoneAccess({ link = false, beforeSend, disabled = false, children }: {
  link?: boolean;
  beforeSend?: () => Promise<unknown>;
  disabled?: boolean;
  children?: React.ReactNode;
}) {
  const [register, setRegister] = useState(false);
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState('');
  const [recipient, setRecipient] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const phone = number.replace(/[\s()-]/g, '').replace(/^8/, '+7');
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setTimeout(() => setCooldown(cooldown - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const submit = async (verify: boolean) => {
    if (busy || (!verify && cooldown)) return;
    if (!/^\+79\d{9}$/.test(phone)) {
      setError('Введи российский мобильный номер, например +7 900 123-45-67 или 8 900 123-45-67.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (!verify) await beforeSend?.();
      await phoneOtp(phone, link, register || Boolean(beforeSend), verify ? code : undefined);
      if (!verify) {
        setCode('');
        setRecipient(phone);
        setCooldown(60);
      }
    } catch (reason) {
      setError(readableAuthError(reason));
    } finally {
      setBusy(false);
    }
  };

  if (!open && link) return <ActionButton variant="secondary" onClick={() => setOpen(true)}>Привязать телефон</ActionButton>;
  if (!open) return <Box className="auth-form">
    {children}
    {phoneAuthEnabled && <ActionButton variant="secondary" disabled={disabled} onClick={() => {
      resetTelegramRedirect();
      setOpen(true);
    }}>Войти по телефону</ActionButton>}
  </Box>;

  return <Form className="auth-form" onSubmit={(event) => { event.preventDefault(); void submit(Boolean(recipient)); }}>
    {recipient ? <>
      <Paragraph className="auth-description">Отправили код на {recipient}</Paragraph>
      <Box><OneTimeCodeField key="code" id="phone-code" label="Код из SMS" required autoFocus
        value={code} disabled={busy} onCode={setCode} /></Box>
    </> : <>
      <Paragraph className="auth-description">{link ? 'Подтверди номер, чтобы входить в этот аккаунт без Telegram.'
        : register ? 'Для нового кабинета тренера нужен свободный номер. Если уже входил через Telegram, сначала привяжи номер в профиле.'
        : beforeSend ? 'Для нового ученика создадим аккаунт. Если уже входил через Telegram, используй номер, привязанный в профиле.'
        : 'Уже входил через Telegram? Сначала привяжи номер в профиле. Для первого входа ученику нужна ссылка тренера.'}</Paragraph>
      <Box><TextField key="phone" id="phone-number" label="Номер телефона" type="tel" autoComplete="tel" placeholder="+7 900 123-45-67"
        required autoFocus value={number} disabled={busy} onChange={(event) => setNumber(event.target.value)} /></Box>
    </>}
    {error && <FormError>{error}</FormError>}
    <ActionButton type="submit" disabled={busy || (recipient ? code.length !== 6 : Boolean(cooldown) || !number.trim())}>
      {busy ? 'Подожди…' : recipient ? link ? 'Подтвердить' : 'Войти' : cooldown ? `Получить код через ${cooldown} с` : 'Получить код'}
    </ActionButton>
    {!recipient && !link && !beforeSend && <ActionButton variant="secondary" disabled={busy} onClick={() => { setRegister(!register); setError(''); }}>
      {register ? 'Войти в свой аккаунт' : 'Зарегистрироваться как тренер'}
    </ActionButton>}
    {recipient && <>
      <ActionButton variant="secondary" disabled={busy || Boolean(cooldown)} onClick={() => void submit(false)}>
        {cooldown ? `Повторить через ${cooldown} с` : 'Отправить ещё раз'}
      </ActionButton>
      <ActionButton variant="secondary" disabled={busy} onClick={() => { setRecipient(''); setCode(''); setError(''); }}>Изменить номер</ActionButton>
    </>}
    <ActionButton variant="secondary" disabled={busy} onClick={() => { setOpen(false); setRegister(false); setRecipient(''); setCode(''); setError(''); }}>Отмена</ActionButton>
  </Form>;
}

function TelegramCodeForm({ onCancel }: { onCancel: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [link, setLink] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void prepareTelegramCode().then(url => {
      if (active) setLink(url);
    }).catch((reason: unknown) => {
      if (!active) return;
      setLink('');
      setError(readableAuthError(reason));
    });
    return () => { active = false; };
  }, [attempt]);

  const openBot = () => {
    if (!link || busy) return;
    try { markTelegramCodeOpened(); }
    catch (reason) {
      setLink('');
      setError(readableAuthError(reason));
      return;
    }
    if (isAppleMobile()) window.location.assign(link);
    else window.open(link, '_blank', 'noopener');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !link || code.length !== 8) return;
    setBusy(true);
    setError('');
    try {
      await signInWithTelegramCode(code);
    } catch (reason) {
      setError(readableAuthError(reason));
    } finally {
      setBusy(false);
    }
  };

  const reset = (cancel: boolean) => {
    resetTelegramCode();
    setCode('');
    setError('');
    setLink(null);
    if (cancel) onCancel();
    else setAttempt(value => value + 1);
  };

  return <Form className="auth-form" onSubmit={submit}>
    <Paragraph className="auth-description">{attempt ? 'Снова открой' : 'Открой'} бота и нажми «Запустить». Вернись на этот экран и введи 8 цифр. Код действует 5 минут.</Paragraph>
    <ActionButton variant={code ? 'secondary' : 'primary'} icon="arrow-up-right" disabled={!link || busy} onClick={openBot}>
      {link === null ? 'Готовим ссылку…' : 'Открыть @reppyappbot'}
    </ActionButton>
    <Box><OneTimeCodeField id="telegram-code" label="Код от @reppyappbot" digits={8}
      aria-invalid={Boolean(error)} aria-describedby={error ? 'telegram-code-error' : undefined}
      required value={code} disabled={!link || busy} onCode={digits => {
        setCode(digits);
        setError('');
      }} /></Box>
    {error && <FormError><Inline id="telegram-code-error">{error}</Inline></FormError>}
    <ActionButton variant={code ? 'primary' : 'secondary'} type="submit" disabled={!link || busy || code.length !== 8}>{busy ? 'Входим…' : 'Войти'}</ActionButton>
    <Box>
      <ActionButton variant="secondary" disabled={link === null || busy} onClick={() => reset(false)}>Запросить новый код</ActionButton>
      <Paragraph className="auth-description">Новый код можно получить раз в 30 секунд.</Paragraph>
    </Box>
    <ActionButton variant="secondary" disabled={link === null || busy} onClick={() => reset(true)}>Отменить</ActionButton>
  </Form>;
}

function OpenInvitation({ onCancel }: { onCancel: () => void }) {
  const [link, setLink] = useState('');
  const [invalid, setInvalid] = useState(false);
  return <Form className="auth-form" onSubmit={event => {
    event.preventDefault();
    const token = extractInvitationToken(link);
    if (!token) setInvalid(true);
    else go('/invite/' + token);
  }}>
    <Box><TextField id="invitation" label="Вставь ссылку от тренера" aria-invalid={invalid} aria-describedby={invalid ? 'invitation-error' : undefined} autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false}
      required value={link} onChange={event => { setLink(event.target.value); setInvalid(false); }} /></Box>
    {invalid && <FormError><Inline id="invitation-error">Вставь полную ссылку из приглашения.</Inline></FormError>}
    <ActionButton type="submit" disabled={!link.trim()}>Открыть приглашение</ActionButton>
    <ActionButton variant="secondary" onClick={onCancel}>Назад</ActionButton>
  </Form>;
}

export function AccountScreen({
  register,
  onRegisteredEmail,
  initialError,
  onTelegramSignIn,
  onCompleteRegistration,
  onResumeTelegram,
  onHome,
}: {
  register: boolean;
  onRegisteredEmail: EmailCompletion;
  initialError?: string;
  onTelegramSignIn: () => Promise<PendingTelegramRegistration | null>;
  onCompleteRegistration: (pending: PendingTelegramRegistration, displayName: string) => Promise<void>;
  onResumeTelegram: () => Promise<PendingTelegramRegistration | null>;
  onHome: () => void;
}) {
  const [pending, setPending] = useState<PendingTelegramRegistration | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(() => hasTelegramRedirectCallback('login'));
  const [error, setError] = useState(() => telegramRedirectError() || initialError || '');
  const resumable = hasTelegramRedirectCallback('login');
  const botOnly = telegramCodeOnly();
  const directCode = botOnly && !phoneAuthEnabled;
  const codeAvailable = !resumable && telegramCodeAvailable();
  const [mode, setMode] = useState<'email' | 'other' | 'invite'>(() =>
    resumable || telegramRedirectError() || pendingTelegramCode() ? 'other' : 'email');
  const [showCode, setShowCode] = useState(() => codeAvailable && !telegramRedirectError() && pendingTelegramCode());

  useEffect(() => {
    if (!hasTelegramRedirectCallback('login')) return;
    let active = true;
    void onResumeTelegram()
      .then((registration) => {
        if (!active || !registration) return;
        setPending(registration);
        setDisplayName(registration.displayName);
      })
      .catch((reason: unknown) => { if (active) setError(readableAuthError(reason)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [onResumeTelegram]);

  const signIn = async (resumeExisting = false) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (!resumeExisting) {
        resetTelegramCode();
        resetTelegramRedirect();
      }
      const registration = await (resumeExisting ? onResumeTelegram() : onTelegramSignIn());
      if (registration) {
        setPending(registration);
        setDisplayName(registration.displayName);
      }
    } catch (reason) {
      setError(readableAuthError(reason));
    } finally {
      setBusy(false);
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!pending) return;
    setBusy(true);
    setError('');
    try {
      await onCompleteRegistration(pending, displayName);
    } catch (reason) {
      setError(readableAuthError(reason));
    } finally {
      setBusy(false);
    }
  };

  if (mode !== 'other') return (
    <Page className="auth-screen">
      <Section className="auth-card">
        <AuthBrand onHome={onHome} />
        {mode === 'invite' ? <>
          <PageTitle>Приглашение</PageTitle>
          <OpenInvitation onCancel={() => setMode('email')} />
        </> : <EmailAccess key={String(register)} initialName={register ? '' : undefined} onVerified={register ? onRegisteredEmail : undefined}
          header={<>
            <PageTitle>{register ? 'Регистрация тренера' : 'Вход'}</PageTitle>
            {initialError && <FormError>{initialError}</FormError>}
          </>}>
            {register ? <>
              <Paragraph className="auth-description">Уже есть кабинет? Войди прежним способом и привяжи почту в профиле.</Paragraph>
              <ActionButton variant="secondary" onClick={() => go('/auth/sign-in')}>Вернуться ко входу</ActionButton>
            </> : <>
              <ActionButton variant="secondary" onClick={() => {
                setShowCode(directCode);
                setMode('other');
              }}>{directCode ? 'Войти по коду из Telegram' : 'Telegram и другие способы'}</ActionButton>
              <Paragraph className="auth-description auth-first-time">Впервые в REPPY?</Paragraph>
              <ActionButton variant="secondary" onClick={() => go('/auth/register-trainer')}>Регистрация тренера</ActionButton>
              <ActionButton variant="secondary" onClick={() => setMode('invite')}>Ученик по приглашению</ActionButton>
            </>}
          </EmailAccess>}
      </Section>
    </Page>
  );

  const codeFirst = codeAvailable && (botOnly || (!telegramRedirectError() && isAppleMobile()));
  const codeAction = codeAvailable && <Box>
    <ActionButton variant={codeFirst ? 'primary' : 'secondary'} disabled={busy} onClick={() => {
      resetTelegramRedirect();
      setError('');
      setShowCode(true);
    }}>Войти по коду из Telegram</ActionButton>
    <Paragraph className="auth-description">Для тех, кто уже входил через Telegram</Paragraph>
  </Box>;

  return (
    <Page className="auth-screen">
      <Section className="auth-card">
        {!showCode && <AuthBrand />}
        <PageTitle>{showCode ? 'Вход по коду' : 'Другие способы входа'}</PageTitle>
        {showCode ? <TelegramCodeForm onCancel={() => {
          setShowCode(false);
          if (directCode) setMode('email');
        }} /> : !pending ? <PhoneAccess disabled={busy}>
          {error && <FormError>{error}</FormError>}
          {codeFirst && codeAction}
          {!botOnly && <ActionButton variant={codeFirst ? 'secondary' : 'primary'} icon={codeFirst ? undefined : 'arrow-right'} disabled={busy} onClick={() => void signIn(resumable)}>{busy ? 'Открываем Telegram…' : resumable ? 'Повторить вход' : telegramRedirectError() ? 'Войти заново' : 'Продолжить через Telegram'}</ActionButton>}
          {resumable && <ActionButton variant="secondary" icon="history" disabled={busy} onClick={() => void signIn()}>Войти заново</ActionButton>}
          {!codeFirst && codeAction}
          <Paragraph className="auth-description">После входа привяжи почту в профиле.</Paragraph>
        </PhoneAccess> : <Form className="auth-form" onSubmit={create}>
          <Paragraph className="auth-description">Аккаунта ещё нет. Проверь имя и создай кабинет тренера — повторно открывать Telegram не нужно.</Paragraph>
          <Box><TextField id="trainer-telegram-name" label="Имя тренера" autoComplete="name" minLength={2} maxLength={120} required value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></Box>
          {pending.username && <Paragraph className="form-notice">Telegram: @{pending.username}</Paragraph>}
          {error && <FormError>{error}</FormError>}
          <ActionButton icon="check" type="submit" disabled={busy || displayName.trim().length < 2}>{busy ? 'Создаём кабинет…' : 'Создать кабинет тренера'}</ActionButton>
          <ActionButton variant="secondary" disabled={busy} onClick={() => { setPending(null); setError(''); }}>Использовать другой Telegram</ActionButton>
        </Form>}
        {!showCode && !pending && <ActionButton variant="secondary" disabled={busy} onClick={() => {
          resetTelegramRedirect();
          setMode('email');
        }}>Войти по почте</ActionButton>}
      </Section>
    </Page>
  );
}

export function SupabaseInvitationScreen({
  token,
  userId,
  email,
  studentName,
  onVerified,
  profile,
  onPreview,
  onTelegramAccept,
  onResumeTelegram,
  onAccept,
  onSignOut,
  onHome,
}: {
  token: string;
  userId?: string;
  email: string;
  studentName?: string;
  onVerified: EmailCompletion;
  profile: AuthProfile | null;
  onPreview: (token: string) => Promise<InvitationPreview>;
  onTelegramAccept: (token: string) => Promise<void>;
  onResumeTelegram: () => Promise<PendingTelegramRegistration | null>;
  onAccept: (token: string, name?: string) => Promise<void>;
  onSignOut: () => Promise<void>;
  onHome: () => void;
}) {
  const botOnly = telegramCodeOnly();
  const directCode = botOnly && !phoneAuthEnabled;
  const [showCode, setShowCode] = useState(() => botOnly && pendingTelegramCode());
  const [login, setLogin] = useState(false);
  const [other, setOther] = useState(() => hasTelegramRedirectCallback('accept-student-invitation') || Boolean(telegramRedirectError()));
  const [name, setName] = useState<string>();
  const [draftKey, setDraftKey] = useState('');
  const newStudent = Boolean(userId && !profile && email);
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [previewError, setPreviewError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(() => hasTelegramRedirectCallback('accept-student-invitation'));
  const [error, setError] = useState(telegramRedirectError);

  useEffect(() => {
    let active = true;
    void onPreview(token)
      .then(async value => {
        if (newStudent) {
          try {
            // Keep the name in this tab only. The invitation token and OTP are never part of the draft.
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
            if (!active) return;
            const key = 'reppy:invitation-name:' + userId + ':' + btoa(String.fromCharCode(...new Uint8Array(hash)));
            setDraftKey(key);
            const draft = sessionStorage.getItem(key);
            if (draft !== null && draft.length <= 120) setName(draft);
          } catch { /* The in-memory name still works if browser storage is disabled. */ }
        }
        if (active) setPreview(value);
      })
      .catch((reason: unknown) => {
        if (active) setPreviewError(reason instanceof Error ? reason : new Error('Проверь подключение и попробуй ещё раз.'));
      });
    return () => { active = false; };
  }, [onPreview, token, newStudent, userId, attempt]);

  useEffect(() => {
    if (!draftKey || !newStudent) return;
    try { sessionStorage.setItem(draftKey, name ?? studentName ?? preview?.studentName ?? ''); }
    catch { /* Best effort in private browsing. */ }
  }, [draftKey, name, newStudent, studentName, preview]);

  useEffect(() => {
    if (!hasTelegramRedirectCallback('accept-student-invitation')) return;
    let active = true;
    void onResumeTelegram()
      .catch((reason: unknown) => { if (active) setError(readableAuthError(reason)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [onResumeTelegram]);

  useEffect(() => {
    if (!preview) return;
    const remaining = new Date(preview.expiresAt).getTime() - Date.now();
    const timer = window.setTimeout(
      () => setExpired(true),
      Math.min(Math.max(remaining + 50, 0), 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [preview]);

  const acceptWithTelegram = async () => {
    setBusy(true);
    setError('');
    try {
      await onPreview(token);
      resetTelegramCode();
      resetTelegramRedirect();
      await onTelegramAccept(token);
    } catch (reason) {
      setError(readableAuthError(reason));
    } finally {
      setBusy(false);
    }
  };

  const displayName = name ?? studentName ?? preview?.studentName ?? '';
  const accept = async (switchAccount = false) => {
    setBusy(true);
    setError('');
    try {
      if (switchAccount) await onSignOut();
      else await onAccept(token, newStudent ? displayName : undefined);
      if (draftKey) {
        try { sessionStorage.removeItem(draftKey); } catch { /* Storage is optional. */ }
      }
    } catch (reason) {
      setError(readableAuthError(reason));
    } finally {
      setBusy(false);
    }
  };

  if (previewError instanceof InvitationUnavailable) {
    return <Page className="invitation-screen"><EmptyState icon="close" title="Ссылка не работает" text={previewError.message} action="На главную" onAction={onHome} /></Page>;
  }
  if (previewError || (attempt > 0 && !preview)) {
    return <Page className="auth-screen">
      <Section className="auth-card">
        <AuthBrand />
        <PageTitle>Не удалось проверить приглашение</PageTitle>
        <Box className="auth-form">
          {previewError && <Paragraph className="auth-description" role="alert">{readableAuthError(previewError)}</Paragraph>}
          <ActionButton disabled={!previewError} onClick={() => {
            setPreviewError(null);
            setAttempt(value => value + 1);
          }}>{previewError ? 'Проверить ещё раз' : 'Проверяем приглашение…'}</ActionButton>
          <ActionButton variant="secondary" onClick={onHome}>На главную</ActionButton>
        </Box>
      </Section>
    </Page>;
  }
  if (expired) {
    return <Page className="invitation-screen"><EmptyState icon="close" title="Ссылка устарела" text="Срок действия приглашения истёк. Попроси тренера создать новую ссылку." action="На главную" onAction={onHome} /></Page>;
  }
  if (!preview) {
    return <LoadingScreen message="Проверяем приглашение…" />;
  }

  const invitationHeader = <Box className="auth-invitation">
    <Paragraph className="auth-description">Тебя приглашает</Paragraph>
    <PageTitle>{preview.trainerName}</PageTitle>
    <Paragraph className="auth-description">Ссылка действует до {new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    }).format(new Date(preview.expiresAt))}</Paragraph>
  </Box>;
  return (
    <Page className="auth-screen">
      <Section className="auth-card">
        {!showCode && <AuthBrand onHome={onHome} />}
        {(userId || (other && !showCode)) && invitationHeader}
        {userId ? (
          <Box className="auth-form">
            {profile && <Paragraph className="auth-description">Аккаунт: {profile.displayName}</Paragraph>}
            {email && <Paragraph className="auth-description">{email}</Paragraph>}
            {newStudent && <Box><TextField id="student-display-name" label="Имя и фамилия" maxLength={120} autoComplete="name" disabled={busy}
              value={displayName} onChange={event => setName(event.target.value)} /></Box>}
            {profile?.role === 'trainer' && <FormError>Аккаунт тренера нельзя привязать как ученика.</FormError>}
            {error && <FormError>{error}</FormError>}
            <ActionButton icon="check" disabled={busy || profile?.role === 'trainer' || (newStudent && Array.from(displayName.trim()).length < 2)}
              onClick={() => void accept()}>Принять приглашение</ActionButton>
            <ActionButton variant="secondary" disabled={busy} onClick={() => void accept(true)}>Войти в другой аккаунт</ActionButton>
            <ActionButton variant="secondary" disabled={busy} onClick={onHome}>Закрыть приглашение</ActionButton>
          </Box>
        ) : showCode ? <>
          <PageTitle>Вход по коду</PageTitle>
          <TelegramCodeForm onCancel={() => setShowCode(false)} />
        </> : other ? (
          <PhoneAccess disabled={busy} beforeSend={() => onPreview(token)}>
            {error && <FormError>{error}</FormError>}
            {botOnly ? <ActionButton disabled={busy} onClick={() => setShowCode(true)}>Войти по коду из Telegram</ActionButton> :
              <ActionButton icon="arrow-right" disabled={busy} onClick={() => void acceptWithTelegram()}>{busy ? 'Открываем Telegram…' : 'Принять через Telegram'}</ActionButton>}
            <ActionButton variant="secondary" disabled={busy} onClick={() => setOther(false)}>Войти по почте</ActionButton>
          </PhoneAccess>
        ) : (
          <EmailAccess key={String(login)} header={invitationHeader} beforeSend={() => onPreview(token)}
            initialName={login ? undefined : preview.studentName} onVerified={onVerified}>
            <ActionButton variant="secondary" onClick={() => setLogin(!login)}>{login ? 'Я новый ученик' : 'Уже есть аккаунт? Войти'}</ActionButton>
            {directCode && <Paragraph className="auth-description">Код от бота подходит тем, кто уже подключил Telegram к REPPY.</Paragraph>}
            <ActionButton variant="secondary" onClick={() => directCode ? setShowCode(true) : setOther(true)}>
              {directCode ? 'Войти по коду из Telegram' : 'Telegram и другие способы'}
            </ActionButton>
            <ActionButton variant="secondary" onClick={() => go('/auth/sign-in', true)}>Закрыть приглашение</ActionButton>
          </EmailAccess>
        )}
      </Section>
    </Page>
  );
}

export function MissingProfileScreen({ onSignOut, onRegister, email, trainerName }: { email?: string; trainerName?: string; onSignOut: () => Promise<void>; onRegister?: (name: string) => Promise<void> }) {
  const [name, setName] = useState(trainerName ?? '');
  const [busy, setBusy] = useState(Boolean(trainerName));
  const [error, setError] = useState('');
  const attempted = useRef(false);
  useEffect(() => {
    if (!onRegister || !trainerName || attempted.current) return;
    attempted.current = true;
    void onRegister(trainerName)
      .catch(reason => setError(readableAuthError(reason)))
      .finally(() => setBusy(false));
  }, [onRegister, trainerName]);
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!onRegister || busy || name.trim().length < 2) return;
    setBusy(true);
    setError('');
    try {
      await onRegister(name.trim());
    } catch (reason) {
      setError(readableAuthError(reason));
    } finally {
      setBusy(false);
    }
  };
  const signOut = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onSignOut();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось выйти из аккаунта. Попробуй ещё раз.');
    } finally {
      setBusy(false);
    }
  };
  if (trainerName && busy) return <LoadingScreen message="Создаём кабинет…" />;
  return (
    <Page className="auth-screen">
      <Section className="auth-card">
        <AuthBrand />
        {onRegister ? <>
          <PageTitle>Новый аккаунт</PageTitle>
          <Form className="auth-form" onSubmit={create}>
            {email ? <Paragraph className="auth-description">Для {email} пока нет профиля. Ученику нужно открыть приглашение от тренера. Если кабинет уже есть, войди прежним способом и привяжи почту в профиле.</Paragraph> :
            <Paragraph className="auth-description">К этому номеру пока не привязан профиль. Если ты ученик, открой приглашение тренера. Если у тебя уже есть кабинет, выйди и привяжи номер в профиле через Telegram.</Paragraph>}
            <Box><TextField id="trainer-name" label={email ? 'Имя и фамилия' : 'Имя тренера'} required minLength={2} maxLength={120} autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /></Box>
            <ActionButton type="submit" disabled={busy || name.trim().length < 2}>Создать кабинет тренера</ActionButton>
          </Form>
        </> : <EmptyState icon="users" title="Профиль ещё не подключён" text="Открой приглашение тренера или выйди и зарегистрируйся как тренер." />}
        {error && <FormError>{error}</FormError>}
        <ActionButton variant="secondary" disabled={busy} onClick={() => void signOut()}>{busy ? 'Выходим…' : 'Выйти'}</ActionButton>
      </Section>
    </Page>
  );
}
