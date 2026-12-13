import { UI_ASSETS } from './ui/assets';
import { Image, Page, Section, Paragraph, PageTitle, Box, Form, Inline } from './ui/elements';
import { useEffect, useState, type FormEvent } from 'react';
import EmptyState from './ui/empty-state';
import type { AuthProfile, InvitationPreview } from './reppy-auth';
import type { PendingTelegramRegistration } from './telegram-login';
import { hasTelegramRedirectCallback, resetTelegramRedirect, telegramRedirectError } from './telegram-login';
import { isAppleMobile, markTelegramCodeOpened, pendingTelegramCode, prepareTelegramCode, resetTelegramCode, signInWithTelegramCode, telegramCodeAvailable } from './telegram-code';
import { ActionButton, FormError, TextField } from './ui/controls';
import { LoadingScreen } from './onboarding-screens';

function AuthBrand() {
  return <Image className="auth-logo" src={UI_ASSETS.wordmark} alt="REPPY" />;
}

function readableAuthError(reason: unknown) {
  const message = reason instanceof Error ? reason.message : 'Не удалось выполнить запрос.';
  const normalized = message.toLowerCase();
  if (normalized.includes('invitation is not available: expired')) return 'Срок действия приглашения истёк. Попроси тренера создать новую ссылку.';
  if (normalized.includes('invitation is not available: revoked')) return 'Тренер отозвал это приглашение. Попроси новую ссылку.';
  if (normalized.includes('invitation is not available: used')) return 'Это приглашение уже использовано. Войди через Telegram.';
  if (normalized.includes('invitation is not available')) return 'Приглашение недействительно или уже использовано.';
  return message;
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
    <Paragraph className="auth-description">{attempt ? 'Снова открой' : 'Открой'} бота и нажми «Запустить». Вернись в REPPY и введи 8 цифр из сообщения бота. Одноразовый код действует 5 минут.</Paragraph>
    <ActionButton variant={code ? 'secondary' : 'primary'} icon="arrow-up-right" disabled={!link || busy} onClick={openBot}>
      {link === null ? 'Готовим ссылку…' : 'Открыть @reppyappbot'}
    </ActionButton>
    <Box><TextField id="telegram-code" label="Код от @reppyappbot" inputMode="numeric" autoComplete="one-time-code"
      aria-invalid={Boolean(error)} aria-describedby={error ? 'telegram-code-error' : undefined}
      required value={code} disabled={!link || busy} onChange={event => {
        setCode(event.target.value.replace(/\D/g, '').slice(0, 8));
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

export function AccountScreen({
  initialError,
  onTelegramSignIn,
  onCompleteRegistration,
  onResumeTelegram,
  onHome,
}: {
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
  const codeAvailable = !resumable && telegramCodeAvailable();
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

  const codeFirst = codeAvailable && !telegramRedirectError() && isAppleMobile();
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
        <Paragraph className="eyebrow">Аккаунт REPPY</Paragraph>
        <PageTitle>{showCode ? 'ВХОД ПО КОДУ' : 'ВОЙТИ ИЛИ СОЗДАТЬ'}</PageTitle>
        {showCode ? <TelegramCodeForm onCancel={() => setShowCode(false)} /> : !pending ? <Box className="auth-form">
          {error && <FormError>{error}</FormError>}
          {codeFirst && codeAction}
          <ActionButton variant={codeFirst ? 'secondary' : 'primary'} icon={codeFirst ? undefined : 'arrow-right'} disabled={busy} onClick={() => void signIn(resumable)}>{busy ? 'Открываем Telegram…' : resumable ? 'Повторить вход' : telegramRedirectError() ? 'Войти заново' : 'Продолжить через Telegram'}</ActionButton>
          {resumable && <ActionButton variant="secondary" icon="history" disabled={busy} onClick={() => void signIn()}>Войти заново</ActionButton>}
          {!codeFirst && codeAction}
          <Paragraph className="auth-description">REPPY откроет уже привязанный кабинет тренера или ученика. Для первого входа ученику нужна ссылка-приглашение от тренера.</Paragraph>
        </Box> : <Form className="auth-form" onSubmit={create}>
          <Paragraph className="auth-description">Аккаунта ещё нет. Проверь имя и создай кабинет тренера — повторно открывать Telegram не нужно.</Paragraph>
          <Box><TextField id="trainer-telegram-name" label="Имя тренера" autoComplete="name" minLength={2} maxLength={120} required value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></Box>
          {pending.username && <Paragraph className="form-notice">Telegram: @{pending.username}</Paragraph>}
          {error && <FormError>{error}</FormError>}
          <ActionButton icon="check" type="submit" disabled={busy || displayName.trim().length < 2}>{busy ? 'Создаём кабинет…' : 'Создать кабинет тренера'}</ActionButton>
          <ActionButton variant="secondary" disabled={busy} onClick={() => { setPending(null); setError(''); }}>Использовать другой Telegram</ActionButton>
        </Form>}
        {!showCode && <ActionButton variant="secondary" icon="home" onClick={onHome}>На главную</ActionButton>}
      </Section>
    </Page>
  );
}

export function SupabaseInvitationScreen({
  token,
  signedIn,
  profile,
  onPreview,
  onTelegramAccept,
  onResumeTelegram,
  onAccept,
  onHome,
}: {
  token: string;
  signedIn: boolean;
  profile: AuthProfile | null;
  onPreview: (token: string) => Promise<InvitationPreview>;
  onTelegramAccept: (token: string) => Promise<void>;
  onResumeTelegram: () => Promise<PendingTelegramRegistration | null>;
  onAccept: (token: string) => Promise<void>;
  onHome: () => void;
}) {
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(() => hasTelegramRedirectCallback('accept-student-invitation'));
  const [error, setError] = useState(telegramRedirectError);

  useEffect(() => {
    let active = true;
    void onPreview(token)
      .then((value) => { if (active) setPreview(value); })
      .catch((reason: unknown) => { if (active) setPreviewError(readableAuthError(reason)); });
    return () => { active = false; };
  }, [onPreview, token]);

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

  const accept = async () => {
    setBusy(true);
    setError('');
    try {
      await onAccept(token);
    } catch (reason) {
      setError(readableAuthError(reason));
    } finally {
      setBusy(false);
    }
  };

  if (previewError) {
    return <Page className="invitation-screen"><EmptyState icon="close" title="Ссылка не работает" text={previewError} action="На главную" onAction={onHome} /></Page>;
  }
  if (expired) {
    return <Page className="invitation-screen"><EmptyState icon="close" title="Ссылка устарела" text="Срок действия приглашения истёк. Попроси тренера создать новую ссылку." action="На главную" onAction={onHome} /></Page>;
  }
  if (!preview) {
    return <LoadingScreen message="Проверяем приглашение…" />;
  }

  return (
    <Page className="invitation-screen">
      <Section className="invitation-card auth-invitation-card">
        <Inline className="invite-avatar">{preview.studentName.trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase()}</Inline>
        <Paragraph className="eyebrow">Приглашение в REPPY</Paragraph>
        <PageTitle>{preview.trainerName.toUpperCase()} ЗОВЁТ ТЕБЯ В КОМАНДУ</PageTitle>
        <Paragraph>Привет, {preview.studentName}! Приглашение действует до {new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'short' }).format(new Date(preview.expiresAt))}.</Paragraph>

        {signedIn ? (
          <Box className="auth-form">
            {profile?.role === 'trainer' && <FormError>Аккаунт тренера нельзя привязать как ученика.</FormError>}
            {error && <FormError>{error}</FormError>}
            <ActionButton icon="check" disabled={busy || profile?.role === 'trainer'} onClick={accept}>{busy ? 'Принимаем…' : 'Принять приглашение'}</ActionButton>
          </Box>
        ) : (
          <Box className="auth-form">
            <Paragraph>Подтверди личность через Telegram — имя ученика уже указал тренер.</Paragraph>
            {error && <FormError>{error}</FormError>}
            <ActionButton icon="arrow-right" disabled={busy} onClick={() => void acceptWithTelegram()}>{busy ? 'Открываем Telegram…' : 'Принять через Telegram'}</ActionButton>
          </Box>
        )}
      </Section>
    </Page>
  );
}

export function MissingProfileScreen({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
  return (
    <Page className="auth-screen">
      <Section className="auth-card">
        <AuthBrand />
        <EmptyState icon="users" title="Профиль ещё не подключён" text="Ученику нужно открыть приглашение тренера. Тренер завершает регистрацию по одноразовой ссылке от REPPY." />
        {error && <FormError>{error}</FormError>}
        <ActionButton variant="secondary" disabled={busy} onClick={() => void signOut()}>{busy ? 'Выходим…' : 'Выйти'}</ActionButton>
      </Section>
    </Page>
  );
}
