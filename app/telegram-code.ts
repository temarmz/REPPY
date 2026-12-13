import { getSupabaseClient, supabaseConfig } from './supabase-client';
import { isStandaloneIOS, resetTelegramRedirect } from './telegram-login';

const STORAGE_KEY = 'reppy-telegram-code';
const ATTEMPT_TTL = 10 * 60_000;
type Attempt = { verifier: string; startedAt: number };

export function telegramCodeAvailable() {
  return Boolean(supabaseConfig);
}

export function isAppleMobile() {
  return isStandaloneIOS() || /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function storage() {
  return isStandaloneIOS() ? window.localStorage : window.sessionStorage;
}

export function resetTelegramCode() {
  try { storage().removeItem(STORAGE_KEY); } catch { /* No usable storage. */ }
}

function currentAttempt(): Attempt | null {
  try {
    const attempt = JSON.parse(storage().getItem(STORAGE_KEY) ?? 'null') as Attempt | null;
    if (attempt && /^[A-Za-z0-9_-]{43}$/.test(attempt.verifier) && Number.isFinite(attempt.startedAt)) {
      const age = Date.now() - attempt.startedAt;
      if (age >= 0 && age < ATTEMPT_TTL) return attempt;
    }
    if (attempt) resetTelegramCode();
  } catch { resetTelegramCode(); }
  return null;
}

export function pendingTelegramCode() {
  return currentAttempt() !== null;
}

// Keep the full code-entry window even if the form sat open before the tap.
// Only the bot can issue a code. Opening a link cannot renew a server-side code.
export function markTelegramCodeOpened() {
  const attempt = currentAttempt();
  if (!attempt) throw new Error('Время входа истекло. Нажми «Запросить новый код» и снова открой бота.');
  try { storage().setItem(STORAGE_KEY, JSON.stringify({ ...attempt, startedAt: Date.now() })); }
  catch { throw new Error('Разреши хранение данных сайта, чтобы получить код.'); }
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function prepareTelegramCode() {
  resetTelegramRedirect();
  let attempt = currentAttempt();
  if (!attempt) {
    attempt = { verifier: encode(crypto.getRandomValues(new Uint8Array(32))), startedAt: Date.now() };
    try { storage().setItem(STORAGE_KEY, JSON.stringify(attempt)); }
    catch { throw new Error('Разреши хранение данных сайта, чтобы получить код.'); }
  }
  // The deep link is public. Only the initiating REPPY instance keeps the verifier.
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(attempt.verifier));
  const start = 'login_' + encode(new Uint8Array(hash));
  return isAppleMobile() ? 'tg://resolve?domain=reppyappbot&start=' + start : 'https://t.me/reppyappbot?start=' + start;
}

export async function signInWithTelegramCode(code: string) {
  const client = getSupabaseClient();
  const attempt = currentAttempt();
  if (!client || !attempt) throw new Error('Время входа истекло. Получи новый код у бота.');
  if (!/^\d{8}$/.test(code)) throw new Error('Введи 8 цифр из сообщения бота.');
  const { data, error } = await client.functions.invoke<{ tokenHash: string }>('telegram-login-code', {
    body: { verifier: attempt.verifier, code },
  });
  if (currentAttempt()?.verifier !== attempt.verifier) throw new Error('Попытка входа изменилась. Получи новый код.');
  if (error || !data?.tokenHash) {
    const status = error?.context?.status;
    if (status === 429) throw new Error('Слишком много попыток. Подожди 5 минут и получи новый код.');
    if (status === 400 || status === 401) throw new Error('Код не подошёл. Проверь цифры или получи новый код у бота.');
    throw new Error('Не удалось проверить код. Проверь соединение и попробуй ещё раз.');
  }
  const result = await client.auth.verifyOtp({ token_hash: data.tokenHash, type: 'magiclink' });
  if (result.error || !result.data.session) throw new Error('Не удалось завершить вход. Получи новый код.');
  resetTelegramCode();
}
