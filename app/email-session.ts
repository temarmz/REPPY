import type { SupabaseClient, User } from '@supabase/supabase-js';

export function validEmail(email: string) {
  return new TextEncoder().encode(email).length <= 254 && !/^\.|\.\.|\.@|\.invalid$/i.test(email)
    && /^[^\s@]{1,64}@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(email);
}

export function confirmedEmail(user?: User) {
  return user?.email_confirmed_at && user.email && validEmail(user.email) ? user.email.toLowerCase() : '';
}

// A failed verify request may race a successful sign-in in another tab.
// Only a server-confirmed refresh may restore a session from browser storage.
export async function recoverEmailSignIn(client: SupabaseClient, email: string) {
  try {
    const { data: { session }, error } = await client.auth.getSession();
    if (error || !session?.user?.id || confirmedEmail(session.user) !== email) return;
    await refreshLinkedSession(client, session.user.id, email);
    return session.user.id;
  } catch {
    // Keep the original verification error. Never replay a one-time code.
    return;
  }
}

type ExpectedLink = { accountId: string; email: string };
let activeLink: ExpectedLink | undefined;

export async function refreshLinkedSession(client: SupabaseClient, accountId: string, email: string) {
  if (activeLink) throw new Error('Дождись завершения привязки.');
  activeLink = { accountId, email };
  try {
    const { data, error } = await client.auth.refreshSession();
    const user = data.session?.user;
    if (error || user?.id !== accountId || confirmedEmail(user) !== email) {
      throw new Error('Не удалось проверить привязку. Обнови профиль или повтори запрос с той же почтой.');
    }
  } finally {
    activeLink = undefined;
  }
}

// Supabase persists the response and fires SIGNED_IN / TOKEN_REFRESHED before
// verifyOtp or refreshSession resolves. Reject a mismatched session before that.
export function guardEmailSessions(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const verify = /\/auth\/v1\/verify(?:\?|$)/.test(url);
    const refresh = /\/auth\/v1\/token\?grant_type=refresh_token(?:&|$)/.test(url);
    if (!verify && !refresh) return fetcher(input, init);

    const link = refresh ? activeLink : undefined;
    const body = verify && typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    const response = await fetcher(input, init);
    const expected = link ?? (refresh ? activeLink : undefined);
    if (!expected && body?.type !== 'email') return response;
    if (!response.ok) {
      // GoTrue may return "code" without exposing its API version header via CORS.
      // In that case the SDK only reads "error_code". Keep explicit OTP failures visible.
      if (verify && response.status >= 400 && response.status < 500) {
        const error = await response.clone().json().catch(() => null);
        if (typeof error?.code === 'string' && !error.error_code) {
          return Response.json({ ...error, error_code: error.code }, { status: response.status, headers: response.headers });
        }
      }
      return response;
    }

    const session = await response.clone().json().catch(() => null);
    const email = expected?.email ?? body?.email;
    if (!email || !session?.user?.id || confirmedEmail(session.user) !== email ||
        (expected && session.user.id !== expected.accountId)) {
      return Response.json({ message: 'Не удалось подтвердить аккаунт.' }, { status: 422 });
    }
    return response;
  };
}
