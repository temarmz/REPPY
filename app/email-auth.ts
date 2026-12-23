import { getSupabaseClient } from './supabase-client';
import { confirmedEmail, recoverEmailSignIn, refreshLinkedSession, validEmail } from './email-session';
import { authServiceError } from './reppy-auth';

const unavailable = 'Не удалось связаться с сервисом. Проверь соединение и попробуй ещё раз.';
const verificationFailed = 'Не удалось проверить код. Попробуй ещё раз.';
const invalidCode = 'Код неверный или устарел. Попробуй ещё раз.';
const invalidEmail = 'Проверь адрес электронной почты.';

export class EmailRateLimit extends Error {
  constructor(readonly seconds: number) {
    super('Слишком много попыток.');
  }
}

export class CodeVerificationError extends Error {
  constructor(message: string, readonly invalid = false) {
    super(message);
  }
}

function verificationError(code?: string) {
  const invalid = code === 'otp_expired' || code === 'otp_invalid' || code === 'invalid_code';
  return new CodeVerificationError(invalid ? invalidCode : verificationFailed, invalid);
}

export async function emailOtp(email: string, create: boolean, token?: string, onRecover?: () => void) {
  const client = getSupabaseClient();
  if (!client) throw new Error(unavailable);
  if (!validEmail(email)) throw new Error(invalidEmail);
  const { data, error } = token
    ? await client.auth.verifyOtp({ email, token, type: 'email' })
    : await client.auth.signInWithOtp({ email, options: { shouldCreateUser: create } });
  if (error) {
    const failure = authServiceError(error.status);
    if (token && failure && error.status !== 429) {
      onRecover?.();
      const userId = await recoverEmailSignIn(client, email);
      if (userId) return userId;
      const interrupted = error.status === 0 || error.status === 408;
      throw new CodeVerificationError(interrupted ? failure + ' Если код уже использован, запроси новый.' : failure);
    }
    if (failure) throw new Error(failure);
    if (token) throw verificationError(error.code);
    if (!create && (error.code === 'otp_disabled' || error.code === 'signup_disabled' || error.status === 422)) {
      throw new Error('Проверь почту. Для первого входа зарегистрируйся как тренер или открой приглашение. Если уже есть аккаунт, войди прежним способом и привяжи почту в профиле.');
    }
    throw new Error('Не удалось отправить письмо. Проверь почту и попробуй ещё раз.');
  }
  if (token && (!data.session || confirmedEmail(data.session.user) !== email)) throw new Error(verificationFailed);
  return data.session?.user.id;
}

export async function linkEmail(accountId: string, email: string, code?: string) {
  const client = getSupabaseClient();
  if (!client) throw new Error(unavailable);
  if (!validEmail(email)) throw new Error(invalidEmail);
  const { data: { session } } = await client.auth.getSession();
  const expired = 'Войди в свой аккаунт ещё раз и повтори привязку.';
  if (!session || session.user.id !== accountId) throw new Error(expired);
  const { data, error } = await client.functions.invoke('link-email', {
    headers: { Authorization: 'Bearer ' + session.access_token },
    body: { email, code },
  });
  if (error) {
    const status = error.context?.status ?? 0;
    switch (status) {
      case 400: {
        const response = await error.context.json().catch(() => null);
        if (response?.error === 'invalid_email') throw new Error(invalidEmail);
        throw code ? verificationError(response?.error) : new Error(unavailable);
      }
      case 401: case 403: throw new Error(expired);
      case 409: throw new Error('Эта почта уже привязана к другому аккаунту.');
      case 429: {
        const response = await error.context.json().catch(() => null);
        const seconds = response?.retryAfterSeconds;
        if (Number.isInteger(seconds) && seconds > 0) throw new EmailRateLimit(seconds);
        break;
      }
    }
    const failure = authServiceError(status);
    if (code && status !== 429) throw new CodeVerificationError(failure ?? verificationFailed);
    throw new Error(failure ?? unavailable);
  }
  if (!code && data?.status === 'sent') return false;
  if (data?.status !== 'linked') throw new Error(unavailable);
  await refreshLinkedSession(client, accountId, email);
  return true;
}
