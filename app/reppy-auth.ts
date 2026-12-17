import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { Role } from './reppy-data';
import { getSupabaseClient, supabaseConfig } from './supabase-client';
import { readRecovery } from './workout-recovery.ts';
import {
  acceptInvitationWithTelegram,
  completeTelegramTrainerRegistration,
  completeTelegramRedirect,
  telegramSignIn,
  type PendingTelegramRegistration,
} from './telegram-login';

export type AuthProfile = {
  id: string;
  role: Role;
  displayName: string;
};

export type InvitationPreview = {
  studentName: string;
  trainerName: string;
  expiresAt: string;
};

export class InvitationUnavailable extends Error {}

export function authServiceError(status?: number) {
  if (status === 0 || status === 408) return 'Связь прервалась. Проверь подключение и попробуй ещё раз.';
  if (status === 429) return 'Слишком много попыток. Подожди немного и попробуй снова.';
  if (status && status >= 500) return 'Сервер REPPY временно недоступен. Попробуй ещё раз позже.';
  return null;
}

const previewFailed = 'Данные приглашения пока недоступны. Попробуй ещё раз.';
const invitationExpired = 'Срок действия приглашения истёк. Попроси тренера создать новую ссылку.';

function invitationFailure(status: number, error: { code?: string; message: string }, fallback: string) {
  const failure = authServiceError(status);
  if (failure) return new Error(failure);
  // Only recognized RPC failures establish that the invitation itself is unusable.
  if (status >= 400 && status < 500) {
    if (error.message === 'Trainer relationship already exists') return new Error('Этот тренер уже связан с твоим аккаунтом.');
    if (error.message === 'Account is not a student') return new Error('Приглашение можно принять только в аккаунте ученика.');
    if (!error.code || error.code === 'P0002') {
      switch (error.message) {
        case 'Invitation is not available: expired': return new InvitationUnavailable(invitationExpired);
        case 'Invitation is not available: revoked': return new InvitationUnavailable('Тренер отозвал это приглашение. Попроси новую ссылку.');
        case 'Invitation is not available: used': return new InvitationUnavailable('Это приглашение уже использовано. Войди в свой аккаунт.');
        case 'Invitation is not available: invalid':
        case 'Invitation is not available': return new InvitationUnavailable('Приглашение недействительно. Попроси тренера создать новую ссылку.');
      }
    }
  }
  return new Error(fallback);
}

type TelegramLinkCode = {
  code: string;
  expires_at: string;
};

export type TelegramConnection = {
  connected: boolean;
  username: string | null;
  firstName: string | null;
  linkedAt: string | null;
};

type AuthStatus = 'disabled' | 'loading' | 'anonymous' | 'authenticated' | 'profile-missing' | 'error';

const connectionError = 'Не удалось загрузить аккаунт. Проверь соединение и попробуй ещё раз.';
const networkFailure = /failed to fetch|fetch failed|networkerror|network request failed|load failed|Сервер долго не отвечает/i;

export function useReppyAuth() {
  const client = useMemo(() => getSupabaseClient(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [status, setStatus] = useState<AuthStatus>(client ? 'loading' : 'disabled');
  const [error, setError] = useState<string>('');
  const profileRequestRef = useRef(0);
  const authEventRef = useRef(0);
  const sessionUserIdRef = useRef<string | null>(null);

  const loadProfile = useCallback(async (nextSession: Session | null) => {
    const request = ++profileRequestRef.current;
    if (!client || !nextSession) {
      if (request !== profileRequestRef.current) return;
      setProfile(null);
      setError('');
      setStatus(client ? 'anonymous' : 'disabled');
      return;
    }

    // Supabase must still have a valid session for this exact user. A local
    // workout alone never authorizes sign-in or a server request.
    const recoverOffline = () => {
      if (!nextSession.expires_at || nextSession.expires_at <= Date.now() / 1000) return false;
      const saved = readRecovery({ getItem: key => window.localStorage.getItem(key) }, nextSession.user.id);
      if (saved) {
        setProfile({ id: nextSession.user.id, role: saved.state.role, displayName: saved.state.role === 'trainer' ? 'Тренер' : 'Ученик' });
        setError('');
        setStatus('authenticated');
        return true;
      }
      return false;
    };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (recoverOffline()) return;
      setError(connectionError);
      setStatus('error');
      return;
    }
    const { data, error: profileError } = await client
      .from('profiles')
      .select('id, role, display_name')
      .eq('id', nextSession.user.id)
      .maybeSingle();

    if (request !== profileRequestRef.current) return;
    if (profileError) {
      const offline = networkFailure.test(profileError.message);
      if (offline && recoverOffline()) return;
      setError(offline ? connectionError : profileError.message);
      setStatus('error');
      return;
    }
    if (!data) {
      setProfile(null);
      setStatus('profile-missing');
      return;
    }

    setProfile((current) => current && current.id === data.id && current.role === data.role && current.displayName === data.display_name
      ? current : { id: data.id, role: data.role as Role, displayName: data.display_name });
    setError('');
    setStatus('authenticated');
  }, [client]);

  useEffect(() => {
    if (!client) return;
    let active = true;
    const initialAuthEvent = authEventRef.current;

    void client.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active || authEventRef.current !== initialAuthEvent) return;
      if (sessionError) {
        setError(networkFailure.test(sessionError.message) ? connectionError : sessionError.message);
        setStatus('error');
        return;
      }
      sessionUserIdRef.current = data.session?.user.id ?? null;
      setSession(data.session);
      void loadProfile(data.session);
    });

    const { data: listener } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      const authEvent = ++authEventRef.current;
      profileRequestRef.current += 1;
      const nextUserId = nextSession?.user.id ?? null;
      const userChanged = sessionUserIdRef.current !== nextUserId;
      sessionUserIdRef.current = nextUserId;
      setSession(nextSession);
      setError('');
      if (!nextSession) {
        setProfile(null);
        setStatus('anonymous');
      } else {
        if (userChanged) {
          setProfile(null);
          setStatus('loading');
        }
      }
      window.setTimeout(() => {
        if (active && authEvent === authEventRef.current) void loadProfile(nextSession);
      }, 0);
    });

    return () => {
      active = false;
      profileRequestRef.current += 1;
      listener.subscription.unsubscribe();
    };
  }, [client, loadProfile]);

  useEffect(() => {
    if (!client || !session) return;
    const refresh = () => { if (sessionUserIdRef.current === session.user.id) void loadProfile(session); };
    window.addEventListener('online', refresh);
    return () => window.removeEventListener('online', refresh);
  }, [client, session, loadProfile]);

  const signInWithTelegram = useCallback(async () => {
    if (!client) throw new Error('Supabase не настроен.');
    setError('');
    return telegramSignIn(client);
  }, [client]);

  const finishTelegramTrainerRegistration = useCallback(async (pending: PendingTelegramRegistration, displayName: string) => {
    if (!client) throw new Error('Supabase не настроен.');
    setError('');
    await completeTelegramTrainerRegistration(client, pending, displayName);
  }, [client]);

  const acceptStudentInvitationWithTelegram = useCallback(async (token: string) => {
    if (!client) throw new Error('Supabase не настроен.');
    setError('');
    const completed = await acceptInvitationWithTelegram(client, token);
    if (!completed) return false;
    const { data } = await client.auth.getSession();
    await loadProfile(data.session);
    return true;
  }, [client, loadProfile]);

  const resumeTelegramRedirect = useCallback(async () => {
    if (!client) throw new Error('Supabase не настроен.');
    const result = await completeTelegramRedirect(client);
    const { data } = await client.auth.getSession();
    await loadProfile(data.session);
    return result;
  }, [client, loadProfile]);

  const registerPhoneTrainer = async (name: string) => {
    if (!client || !session) throw new Error('Войди по телефону ещё раз.');
    const { error } = await client.rpc('register_phone_trainer', { p_display_name: name.trim() });
    if (error) throw new Error('Не удалось создать кабинет. Попробуй ещё раз.');
    await loadProfile(session);
  };

  const registerEmailTrainer = useCallback(async (name: string) => {
    if (!client || !session) throw new Error('Войди по почте ещё раз.');
    const { error } = await client.rpc('register_email_trainer', { p_display_name: name.trim() });
    if (error) throw new Error('Не удалось создать кабинет. Попробуй ещё раз.');
    await loadProfile(session);
  }, [client, session, loadProfile]);

  const signOut = useCallback(async () => {
    if (!client) return;
    // As on iPhone, signing out here must leave other devices signed in.
    const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
    if (signOutError) throw new Error(signOutError.message);
    setProfile(null);
    setSession(null);
    setStatus('anonymous');
  }, [client]);

  const previewInvitation = useCallback(async (token: string): Promise<InvitationPreview> => {
    if (!client) throw new Error(previewFailed);
    const { data, error, status } = await client.rpc('get_student_invitation_preview', { p_token: token });
    if (error) throw invitationFailure(status, error, previewFailed);
    const preview = data as InvitationPreview;
    if (typeof preview?.studentName !== 'string' || !preview.studentName.trim() ||
        typeof preview.trainerName !== 'string' || !preview.trainerName.trim() ||
        typeof preview.expiresAt !== 'string' || !Number.isFinite(Date.parse(preview.expiresAt))) {
      throw new Error(previewFailed);
    }
    if (Date.parse(preview.expiresAt) <= Date.now()) throw new InvitationUnavailable(invitationExpired);
    return preview;
  }, [client]);

  const acceptInvitation = useCallback(async (token: string, name?: string) => {
    if (!client) throw new Error('Supabase не настроен.');
    const { error: acceptError, status } = await client.rpc('accept_student_invitation', { p_token: token, p_display_name: name?.trim() });
    if (acceptError) throw invitationFailure(status, acceptError, 'Не удалось принять приглашение. Попробуй ещё раз.');
    const { data } = await client.auth.getSession();
    await loadProfile(data.session);
  }, [client, loadProfile]);

  const createTelegramLink = useCallback(async () => {
    if (!client) throw new Error('Supabase не настроен.');
    const { data, error: linkError } = await client.rpc('create_telegram_link_code');
    if (linkError) throw new Error(linkError.message);
    const link = (data as TelegramLinkCode[] | null)?.[0];
    if (!link?.code) throw new Error('Не удалось создать ссылку для Telegram.');
    return `https://t.me/reppyappbot?start=${encodeURIComponent(link.code)}`;
  }, [client]);

  const getTelegramConnection = useCallback(async (): Promise<TelegramConnection> => {
    if (!client) throw new Error('Supabase не настроен.');
    const { data, error: connectionError } = await client.rpc('get_telegram_connection');
    if (connectionError) throw new Error(connectionError.message);
    const connection = (data as Array<{
      connected: boolean;
      username: string | null;
      first_name: string | null;
      linked_at: string | null;
    }> | null)?.[0];
    return {
      connected: connection?.connected === true,
      username: connection?.username ?? null,
      firstName: connection?.first_name ?? null,
      linkedAt: connection?.linked_at ?? null,
    };
  }, [client]);

  return {
    enabled: Boolean(supabaseConfig),
    status,
    session,
    profile,
    error,
    signInWithTelegram,
    finishTelegramTrainerRegistration,
    acceptStudentInvitationWithTelegram,
    resumeTelegramRedirect,
    signOut,
    registerPhoneTrainer,
    registerEmailTrainer,
    previewInvitation,
    acceptInvitation,
    createTelegramLink,
    getTelegramConnection,
    refreshProfile: () => loadProfile(session),
  };
}

export async function phoneOtp(phone: string, link: boolean, shouldCreateUser: boolean, token?: string) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase не настроен.');
  const { error } = token
    ? await client.auth.verifyOtp({ phone, token, type: link ? 'phone_change' : 'sms' })
    : link
      ? await client.auth.updateUser({ phone })
      : await client.auth.signInWithOtp({ phone, options: { shouldCreateUser } });
  if (!error) return;
  if (error.status === 429) throw new Error('Слишком много попыток. Подожди немного и попробуй снова.');
  if (error.code === 'phone_exists' || error.code === 'identity_already_exists') {
    throw new Error('Этот номер уже привязан к другому аккаунту.');
  }
  if (error.status === 0 || (error.status ?? 0) >= 500) throw new Error('Не удалось связаться с сервисом. Попробуй ещё раз.');
  throw new Error(token ? 'Код неверный или устарел. Проверь цифры или запроси новый код.' : 'Не удалось отправить SMS. Проверь номер и попробуй ещё раз.');
}
