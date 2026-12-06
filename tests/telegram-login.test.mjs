import assert from 'node:assert/strict';
import test from 'node:test';

import { acceptInvitationWithTelegram, completeTelegramTrainerRegistration, completeTelegramRedirect, restoreTelegramCallbackRoute, telegramSignIn } from '../app/telegram-login.ts';

function installTelegramWindow(result = 'telegram-id-token', { replacePopupProxy = false } = {}) {
  const popup = {
    closed: false,
    close() { this.closed = true; },
    focus() {},
  };
  const listeners = new Set();
  globalThis.window = {
    screenX: 0,
    outerWidth: 390,
    screen: { height: 844 },
    location: { origin: 'https://temarmz.github.io', pathname: '/REPPY/' },
    open: () => popup,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    addEventListener(type, listener) {
      if (type !== 'message') return;
      listeners.add(listener);
      setTimeout(() => listener({
        origin: 'https://oauth.telegram.org',
        source: replacePopupProxy ? {} : popup,
        data: { event: 'auth_result', result },
      }), 0);
    },
    removeEventListener(_type, listener) { listeners.delete(listener); },
  };
  return popup;
}

test('единый Telegram-вход принимает ответ после замены popup-окна мобильным Safari', async (t) => {
  const previousWindow = globalThis.window;
  t.after(() => { globalThis.window = previousWindow; });
  const popup = installTelegramWindow('telegram-id-token', { replacePopupProxy: true });
  const client = {
    functions: {
      invoke: async (_name, { body }) => body.action === 'config' ? ({ data: { redirectFlowConfigured: false }, error: null }) : ({
        data: {
          status: 'registration-required',
          registrationToken: 'verified-registration',
          telegram: { displayName: 'Новый тренер', username: 'new_trainer' },
        },
        error: null,
      }),
    },
    auth: { verifyOtp: async () => assert.fail('Сессия не должна применяться до подтверждения регистрации') },
  };

  const pending = await telegramSignIn(client);

  assert.equal(pending.displayName, 'Новый тренер');
  assert.equal(pending.username, 'new_trainer');
  assert.equal(pending.idToken, 'telegram-id-token');
  assert.equal(pending.registrationToken, 'verified-registration');
  assert.equal(popup.closed, true);
});

test('registration keeps verified identity while the trainer edits the name and retries', async () => {
  const requests = [];
  let attempts = 0;
  const client = {
    functions: { invoke: async (_name, { body }) => {
      requests.push(body);
      if (++attempts === 1) return { error: { context: { body: { error: 'Сбой сети' } } } };
      return { data: { tokenHash: 'session' } };
    } },
    auth: { verifyOtp: async () => ({ error: null }) },
  };
  const pending = { registrationToken: 'verified-registration', idToken: 'expired-telegram-token', nonce: 'nonce', displayName: 'Richard C.', username: null };
  await assert.rejects(completeTelegramTrainerRegistration(client, pending, 'Ричард Тестирович'), /Сбой сети/);
  await completeTelegramTrainerRegistration(client, pending, 'Ричард Тестирович');
  assert.equal(requests[1].registrationToken, 'verified-registration');
  assert.equal(requests[1].displayName, 'Ричард Тестирович');
});

test('единый Telegram-вход сразу применяет сессию существующего аккаунта', async (t) => {
  const previousWindow = globalThis.window;
  t.after(() => { globalThis.window = previousWindow; });
  installTelegramWindow();
  let appliedToken = '';
  const client = {
    functions: {
      invoke: async (_name, { body }) => body.action === 'config'
        ? ({ data: { redirectFlowConfigured: false }, error: null })
        : ({ data: { status: 'authenticated', tokenHash: 'session-token' }, error: null }),
    },
    auth: {
      verifyOtp: async ({ token_hash }) => {
        appliedToken = token_hash;
        return { error: null };
      },
    },
  };

  const pending = await telegramSignIn(client);

  assert.equal(pending, null);
  assert.equal(appliedToken, 'session-token');
});

test('мобильный вход использует полный redirect с PKCE вместо popup', async (t) => {
  const previousWindow = globalThis.window;
  const values = new Map();
  let assigned = '';
  let popupOpened = false;
  t.after(() => { globalThis.window = previousWindow; });
  globalThis.window = {
    location: {
      origin: 'https://temarmz.github.io', pathname: '/REPPY/', search: '', hash: '#/auth/sign-in',
      assign(value) { assigned = value; },
    },
    sessionStorage: {
      getItem(key) { return values.get(key) ?? null; },
      setItem(key, value) { values.set(key, value); },
      removeItem(key) { values.delete(key); },
    },
    open() { popupOpened = true; return null; },
  };
  const client = {
    functions: { invoke: async () => ({ data: { redirectFlowConfigured: true }, error: null }) },
    auth: { verifyOtp: async () => assert.fail('До возврата из Telegram сессия не применяется') },
  };

  await telegramSignIn(client);

  const url = new URL(assigned);
  assert.equal(url.origin, 'https://oauth.telegram.org');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://temarmz.github.io/REPPY/');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge'));
  assert.equal(popupOpened, false);
  assert.ok(values.get('reppy-telegram-oidc'));
});

test('Timeweb invitation returns to the same site and exchanges the code with the same redirect URI', async (t) => {
  const previousWindow = globalThis.window;
  t.after(() => { globalThis.window = previousWindow; });
  const callback = 'https://temarmz-reppy-fd37.twc1.net/';
  const invitationHash = '#/invite/qa-invitation';
  const location = new URL(`${callback}${invitationHash}`);
  let assigned;
  location.assign = url => { assigned = new URL(url); };
  const values = new Map();
  globalThis.window = {
    location,
    history: { replaceState(_state, _unused, url) { location.href = new URL(url, location).href; } },
    sessionStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
  };
  const actions = [];
  const client = {
    functions: { invoke: async (_name, { body }) => {
      actions.push(body.action);
      if (body.action === 'config') return { data: { redirectFlowConfigured: true }, error: null };
      if (body.action === 'exchange-code') {
        assert.equal(body.redirectUri, callback);
        return { data: { idToken: 'qa-id-token' }, error: null };
      }
      assert.equal(body.invitationToken, 'qa-invitation');
      return { data: { status: 'authenticated', tokenHash: 'qa-session-token' }, error: null };
    } },
    auth: { verifyOtp: async ({ token_hash }) => {
      assert.equal(token_hash, 'qa-session-token');
      return { error: null };
    } },
  };

  assert.equal(await acceptInvitationWithTelegram(client, 'qa-invitation'), false);
  assert.equal(assigned.searchParams.get('redirect_uri'), callback);
  location.href = `${callback}?code=qa-code&state=${assigned.searchParams.get('state')}`;
  restoreTelegramCallbackRoute();
  assert.equal(location.hash, invitationHash);
  await completeTelegramRedirect(client);
  assert.deepEqual(actions, ['config', 'exchange-code', 'accept-student-invitation']);
  assert.equal(location.href, `${callback}${invitationHash}`);
  assert.equal(values.size, 0);
});

test('ошибка Telegram без Response.json не показывает техническую JS-ошибку', async () => {
  const client = {
    functions: {
      invoke: async () => ({ data: null, error: { message: 'FunctionsHttpError', context: { status: 500 } } }),
    },
  };

  await assert.rejects(() => telegramSignIn(client), /Не удалось связаться с Telegram/);
});

test('Telegram redirect restores its route and clears callback credentials without losing the history position', async (t) => {
  const previousWindow = globalThis.window;
  t.after(() => { globalThis.window = previousWindow; });
  const pending = { action: 'login', state: 'qa-state', nonce: 'qa-nonce', verifier: 'qa-verifier',
    returnHash: '#/auth/sign-in', startedAt: Date.now() };
  let stored = JSON.stringify(pending);
  const location = new URL('https://temarmz.github.io/REPPY/?code=qa-code&state=qa-state');
  const history = {
    state: { reppyIndex: 7, reppyModal: 'old-modal' },
    replaceState(state, _unused, url) { this.state = state; location.href = new URL(url, location).href; },
  };
  globalThis.window = {
    location, history,
    sessionStorage: { getItem: () => stored, removeItem: () => { stored = null; } },
  };
  restoreTelegramCallbackRoute();
  assert.equal(location.hash, pending.returnHash);
  assert.equal(location.search, '?code=qa-code&state=qa-state');
  const actions = [];
  let sessions = 0;
  const client = {
    functions: { invoke: async (_name, { body }) => {
      actions.push(body.action);
      return { data: body.action === 'exchange-code' ? { idToken: 'qa-id-token' }
        : { status: 'authenticated', tokenHash: 'qa-session-token' }, error: null };
    } },
    auth: { verifyOtp: async ({ token_hash }) => {
      assert.equal(token_hash, 'qa-session-token'); sessions++;
      return { error: null };
    } },
  };
  const completion = completeTelegramRedirect(client);
  assert.equal(completeTelegramRedirect(client), completion);
  assert.equal(await completion, null);
  assert.deepEqual(actions, ['exchange-code', 'login']);
  assert.equal(sessions, 1);
  assert.equal(stored, null);
  assert.equal(location.search, '');
  assert.equal(location.hash, pending.returnHash);
  assert.deepEqual(history.state, { reppyIndex: 7 });
});
