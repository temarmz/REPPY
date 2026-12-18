import type { SupabaseClient } from '@supabase/supabase-js';
import { replaceHistoryEntry } from './browser-history.ts';

export type PendingTelegramRegistration = {
  registrationToken?: string;
  idToken: string;
  nonce: string;
  displayName: string;
  username: string | null;
};

type TelegramAuthResponse = {
  registrationToken?: string;
  code?: string;
  status?: 'authenticated' | 'registration-required';
  tokenHash?: string;
  telegram?: { displayName?: string; username?: string | null };
  error?: string;
  retryAfterSeconds?: number;
  redirectFlowConfigured?: boolean;
  idToken?: string;
};

type RedirectIntent = { action: 'login' } | { action: 'accept-student-invitation'; invitationToken: string };
type PendingRedirect = RedirectIntent & { state: string; nonce: string; verifier: string; returnHash: string; startedAt: number };
const REDIRECT_STORAGE_KEY = 'reppy-telegram-oidc';
const REDIRECT_LIFETIME = 10 * 60_000;
const EXPIRED_REDIRECT = 'Ответ Telegram устарел или повреждён. Попробуй войти ещё раз.';
let redirectError = '';

export function telegramRedirectError() {
  return redirectError;
}

export function isStandaloneIOS() {
  return (window.navigator as Navigator & { standalone?: boolean } | undefined)?.standalone === true;
}

// Home Screen web apps can recreate the page on return. Keep at most one
// short-lived attempt in that app's own store. Ordinary tabs stay isolated.
function redirectStorage() {
  return isStandaloneIOS() ? window.localStorage : window.sessionStorage;
}

function clearPendingRedirect() {
  try { redirectStorage().removeItem(REDIRECT_STORAGE_KEY); } catch { /* Best effort when storage is disabled. */ }
}

function isFresh(pending: PendingRedirect) {
  const age = Date.now() - pending.startedAt;
  return Number.isFinite(pending.startedAt) && age >= 0 && age < REDIRECT_LIFETIME;
}
const PAGES_REDIRECT_URI = 'https://temarmz.github.io/REPPY/';
const TIMEWEB_ORIGIN = 'https://temarmz-reppy-fd37.twc1.net';
const REPPY_ORIGIN = 'https://reppyapp.ru';

// Use the bot until the new origin and callback are enabled in BotFather.
export function telegramCodeOnly() {
  return typeof window !== 'undefined' && window.location.origin === REPPY_ORIGIN;
}

export function invitationUrl(token: string) {
  const { origin, pathname } = window.location;
  // Keep links usable in installed iPhone builds that only accept the previous hosts.
  const base = origin === REPPY_ORIGIN || origin === TIMEWEB_ORIGIN || origin === 'https://temarmz.github.io'
    ? `${TIMEWEB_ORIGIN}/` : `${origin}${pathname}`;
  return `${base}#/invite/${encodeURIComponent(token)}`;
}

function telegramRedirectUri() {
  if (telegramCodeOnly()) throw new Error('Войди по коду из Telegram.');
  return window.location.origin === TIMEWEB_ORIGIN ? `${TIMEWEB_ORIGIN}/` : PAGES_REDIRECT_URI;
}

// OAuth client IDs are public identifiers. Keeping this value in the browser
// lets us open Telegram synchronously from the click handler, which prevents
// Safari and embedded browsers from blocking or losing the popup.
const TELEGRAM_OIDC_CLIENT_ID = 8840817445;

function randomNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomUrlToken(size = 32) {
  return base64Url(crypto.getRandomValues(new Uint8Array(size)));
}

function loadPendingRedirect(): PendingRedirect | null {
  try {
    const pending = JSON.parse(redirectStorage().getItem(REDIRECT_STORAGE_KEY) ?? 'null') as PendingRedirect | null;
    if (!pending || typeof pending.state !== 'string' || !pending.state || !pending.nonce || !pending.verifier
      || typeof pending.returnHash !== 'string' || !pending.returnHash.startsWith('#/')) return null;
    if (pending.action === 'login') return pending;
    return pending.action === 'accept-student-invitation' && pending.invitationToken ? pending : null;
  }
  catch { return null; }
}

export function hasTelegramRedirectCallback(action?: RedirectIntent['action']) {
  const query = new URLSearchParams(window.location.search);
  const pending = loadPendingRedirect();
  return Boolean(query.get('code') && pending && query.get('state') === pending.state && (!action || pending.action === action));
}

export function restoreTelegramCallbackRoute() {
  redirectError = '';
  const query = new URLSearchParams(window.location.search);
  const pending = loadPendingRedirect();
  const fresh = pending && isFresh(pending);
  if (pending && !fresh) clearPendingRedirect();
  if (!query.has('code') && !(query.has('error') && query.has('state'))) return;
  const matches = pending && query.get('state') === pending.state;
  if (!matches || !fresh || !query.get('code') || query.has('error')) {
    // Never reveal an invitation or discard a newer attempt on a foreign callback.
    if (matches) clearPendingRedirect();
    redirectError = !matches
      ? 'Не удалось найти эту попытку входа через Telegram. Начни вход на этом устройстве ещё раз.'
      : query.get('error') === 'access_denied' ? 'Вход через Telegram отменён.' : EXPIRED_REDIRECT;
    replaceHistoryEntry({}, window.location.pathname + (matches && fresh ? pending.returnHash : '#/auth/sign-in'));
    return;
  }
  replaceHistoryEntry({}, window.location.pathname + window.location.search + pending.returnHash);
}

async function beginRedirectAuthorization(intent: RedirectIntent) {
  const verifier = randomUrlToken(64);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const pending: PendingRedirect = {
    ...intent,
    state: randomUrlToken(),
    nonce: randomNonce(),
    verifier,
    returnHash: window.location.hash || (intent.action === 'login' ? '#/auth/sign-in' : '#/'),
    startedAt: Date.now(),
  };
  try { redirectStorage().setItem(REDIRECT_STORAGE_KEY, JSON.stringify(pending)); }
  catch { throw new Error('REPPY не может сохранить попытку входа. Разреши хранение данных сайта и попробуй снова.'); }
  const authUrl = new URL('https://oauth.telegram.org/auth');
  authUrl.search = new URLSearchParams({
    response_type: 'code', client_id: String(TELEGRAM_OIDC_CLIENT_ID), redirect_uri: telegramRedirectUri(),
    scope: 'openid profile telegram:bot_access', state: pending.state, nonce: pending.nonce,
    code_challenge: base64Url(new Uint8Array(digest)), code_challenge_method: 'S256', lang: 'ru',
  }).toString();
  window.location.assign(authUrl.toString());
}

async function redirectFlowEnabled(client: SupabaseClient) {
  if (telegramCodeOnly()) throw new Error('Войди по коду из Telegram.');
  const config = await callTelegramAuth(client, { action: 'config' });
  return config.redirectFlowConfigured === true;
}

async function callTelegramAuth(client: SupabaseClient, body: Record<string, unknown>) {
  const { data, error } = await client.functions.invoke<TelegramAuthResponse>('telegram-auth', { body });
  if (error) {
    const context = typeof error === 'object' && error && 'context' in error
      ? (error as { context?: unknown }).context
      : undefined;
    let payload: TelegramAuthResponse | null = null;
    if (context && typeof context === 'object') {
      try {
        if ('json' in context && typeof context.json === 'function') {
          payload = await context.json() as TelegramAuthResponse;
        } else if ('body' in context) {
          const rawBody = (context as { body?: unknown }).body;
          payload = typeof rawBody === 'string'
            ? JSON.parse(rawBody) as TelegramAuthResponse
            : rawBody && typeof rawBody === 'object' ? rawBody as TelegramAuthResponse : null;
        }
      } catch { /* Malformed error bodies must not leak parser errors to the UI. */ }
    }
    if (payload?.code === 'rate_limited') {
      const seconds = Math.max(1, Number(payload.retryAfterSeconds) || 60);
      throw new Error(`Слишком много попыток. Повторите через ${seconds} сек.`);
    }
    throw new Error(payload?.error || 'Не удалось связаться с Telegram. Проверь соединение и попробуй ещё раз.');
  }
  if (!data) throw new Error('Telegram не вернул данные входа.');
  if (data.error) throw new Error(data.error);
  return data;
}

function telegramAuthorizationError(reason?: string) {
  const normalized = reason?.toLowerCase() ?? '';
  if (normalized.includes('cancel') || normalized.includes('closed') || normalized.includes('denied')) {
    return new Error('Вход через Telegram отменён. Можно безопасно попробовать ещё раз.');
  }
  return new Error(reason || 'Telegram не подтвердил вход. Попробуйте ещё раз.');
}

async function authorizeTelegram() {
  const width = 550;
  const height = 650;
  const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
  const top = Math.max(0, (window.screen.height - height) / 2);
  const nonce = randomNonce();
  const redirectUri = `${window.location.origin}${window.location.pathname}`;
  const authUrl = new URL('https://oauth.telegram.org/auth');
  authUrl.search = new URLSearchParams({
    response_type: 'post_message',
    client_id: String(TELEGRAM_OIDC_CLIENT_ID),
    redirect_uri: redirectUri,
    scope: 'openid profile telegram:bot_access',
    nonce,
    lang: 'ru',
  }).toString();

  let popup: Window | null = null;
  const closePopup = () => popup?.close();
  try {
    const idToken = await new Promise<string>((resolve, reject) => {
      let settled = false;
      let popupClosedAt = 0;
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onMessage);
        window.clearInterval(closeCheck);
        window.clearTimeout(responseTimeout);
        action();
      };
      const onMessage = (event: MessageEvent) => {
        // iOS Safari may recreate the popup WindowProxy after switching to
        // the Telegram app. The exact origin and the server-verified nonce
        // authenticate the response; object identity is not reliable there.
        if (event.origin !== 'https://oauth.telegram.org') return;
        let data = event.data as { event?: string; result?: string; error?: string };
        if (typeof event.data === 'string') {
          try { data = JSON.parse(event.data) as typeof data; } catch { return; }
        }
        if (data?.event !== 'auth_result') return;
        if (typeof data.result === 'string') finish(() => resolve(data.result!));
        else finish(() => reject(telegramAuthorizationError(data.error)));
      };
      const closeCheck = window.setInterval(() => {
        if (!popup?.closed) {
          popupClosedAt = 0;
          return;
        }
        // Safari can report the popup as closed just before delivering its
        // final postMessage. Give that message a short chance to arrive.
        if (!popupClosedAt) popupClosedAt = Date.now();
        if (Date.now() - popupClosedAt >= 750) finish(() => reject(telegramAuthorizationError('popup_closed')));
      }, 250);
      const responseTimeout = window.setTimeout(() => {
        finish(() => reject(new Error('Telegram не ответил. Закрой окно входа и попробуй ещё раз.')));
      }, 90_000);
      window.addEventListener('message', onMessage);
      popup = window.open(
        authUrl.toString(),
        'telegram_oidc_login',
        `width=${width},height=${height},left=${left},top=${top},status=0,location=0,menubar=0,toolbar=0`,
      );
      if (!popup) {
        finish(() => reject(new Error('Браузер заблокировал окно Telegram. Разреши всплывающие окна для REPPY.')));
        return;
      }
      popup.focus();
    });
    closePopup();
    return { idToken, nonce };
  } catch (error) {
    closePopup();
    throw error;
  }
}

async function applySession(client: SupabaseClient, tokenHash?: string) {
  if (!tokenHash) throw new Error('Сервер не выдал сессию REPPY.');
  const { error } = await client.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' });
  if (error) throw new Error(error.message);
}

export async function telegramSignIn(client: SupabaseClient) {
  if (await redirectFlowEnabled(client)) {
    await beginRedirectAuthorization({ action: 'login' });
    return null;
  }
  const authorization = await authorizeTelegram();
  const result = await callTelegramAuth(client, { action: 'login', ...authorization });
  if (result.status === 'registration-required') {
    return {
      ...authorization,
      registrationToken: result.registrationToken,
      displayName: result.telegram?.displayName || '',
      username: result.telegram?.username ?? null,
    } satisfies PendingTelegramRegistration;
  }
  await applySession(client, result.tokenHash);
  return null;
}

export async function completeTelegramTrainerRegistration(
  client: SupabaseClient,
  pending: PendingTelegramRegistration,
  displayName: string,
) {
  const result = await callTelegramAuth(client, {
    action: 'register-trainer',
    registrationToken: pending.registrationToken,
    idToken: pending.idToken,
    nonce: pending.nonce,
    displayName,
  });
  await applySession(client, result.tokenHash);
}

export async function acceptInvitationWithTelegram(client: SupabaseClient, invitationToken: string) {
  if (await redirectFlowEnabled(client)) {
    await beginRedirectAuthorization({ action: 'accept-student-invitation', invitationToken });
    return false;
  }
  const authorization = await authorizeTelegram();
  const result = await callTelegramAuth(client, {
    action: 'accept-student-invitation',
    invitationToken,
    ...authorization,
  });
  await applySession(client, result.tokenHash);
  return true;
}

let redirectCompletion: { key: string; promise: Promise<PendingTelegramRegistration | null> } | null = null;
let redirectAuthorization: { key: string; idToken: string } | null = null;

function redirectCallback() {
  const pending = loadPendingRedirect();
  const query = new URLSearchParams(window.location.search);
  const code = query.get('code') ?? '';
  const state = query.get('state') ?? '';
  return { pending, code, state, key: JSON.stringify([code, state, pending]) };
}

export function resetTelegramRedirect() {
  redirectError = '';
  redirectCompletion = null;
  redirectAuthorization = null;
  clearPendingRedirect();
  const query = new URLSearchParams(window.location.search);
  if (query.has('code') || query.has('state')) {
    replaceHistoryEntry({}, `${window.location.pathname}${window.location.hash}`);
  }
}

export function completeTelegramRedirect(client: SupabaseClient) {
  const { pending, code, state, key } = redirectCallback();
  if (redirectCompletion?.key === key) return redirectCompletion.promise;
  const completion = (async () => {
    if (!pending || !code || !state || state !== pending.state || !isFresh(pending)) {
      throw new Error(EXPIRED_REDIRECT);
    }
    // OAuth codes are single-use. Keep a successful exchange only in memory
    // so a later network failure can retry without consuming that code again.
    let idToken = redirectAuthorization?.key === key ? redirectAuthorization.idToken : undefined;
    if (!idToken) {
      const exchange = await callTelegramAuth(client, {
        action: 'exchange-code', code, verifier: pending.verifier, nonce: pending.nonce, redirectUri: telegramRedirectUri(),
      });
      if (!exchange.idToken) throw new Error('Telegram не вернул подтверждение входа.');
      if (redirectCallback().key !== key) throw new DOMException('Попытка входа изменилась.', 'AbortError');
      idToken = exchange.idToken;
      redirectAuthorization = { key, idToken };
    }
    const authorization = { idToken, nonce: pending.nonce };
    const result = await callTelegramAuth(client, pending.action === 'login'
      ? { action: 'login', ...authorization }
      : { action: 'accept-student-invitation', invitationToken: pending.invitationToken, ...authorization });
    if (redirectCallback().key !== key) throw new DOMException('Попытка входа изменилась.', 'AbortError');
    const registration = result.status === 'registration-required'
      ? { ...authorization, registrationToken: result.registrationToken, displayName: result.telegram?.displayName || '', username: result.telegram?.username ?? null }
      : null;
    if (!registration) await applySession(client, result.tokenHash);
    if (redirectCallback().key === key) {
      replaceHistoryEntry({}, `${window.location.pathname}${pending.returnHash}`);
      clearPendingRedirect();
    }
    if (redirectAuthorization?.key === key) redirectAuthorization = null;
    return registration;
  })();
  redirectCompletion = { key, promise: completion };
  void completion.catch(() => {
    if (redirectCompletion?.promise === completion) redirectCompletion = null;
  });
  return completion;
}
