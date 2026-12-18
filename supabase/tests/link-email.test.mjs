import assert from 'node:assert/strict';
import test from 'node:test';
import { deliver, handle } from '../functions/link-email/handler.ts';
import { telegramSession } from '../functions/telegram-auth/session.ts';
import { telegramCorsHeaders } from '../functions/_shared/telegram-web.ts';

test('email link CORS allows the deployed site and excludes local origins', () => {
  const site = 'https://temarmz-reppy-fd37.twc1.net';
  const allowed = origin => telegramCorsHeaders(new Request('https://test', {
    method: 'OPTIONS', headers: { origin },
  })).get('Access-Control-Allow-Origin');
  assert.equal(allowed('http://127.0.0.1:5187'), null);
  assert.equal(allowed('http://localhost:5187'), null);
  assert.equal(allowed(site + '.example.test'), null);
  assert.equal(allowed(site), site);
  assert.equal(allowed('https://reppyapp.ru'), 'https://reppyapp.ru');
  assert.equal(allowed('https://www.reppyapp.ru'), null);
  assert.equal(allowed('https://reppyapp.ru.example.test'), null);
});

const address = 'student+training@example.test';
function fixture() {
  const state = { user: { id: 'existing', email: 'telegram-123@users.reppy.invalid' }, sends: [], updates: [], claims: [] };
  const admin = {
    auth: {
      async getUser(token) {
        return { data: { user: token === 'valid' ? state.user : null } };
      },
      admin: {
        async updateUserById(id, attrs) {
          state.updates.push({ id, attrs });
          if (state.conflict) return { error: { code: 'email_exists' }, data: { user: null } };
          state.user = { id, email: attrs.email, email_confirmed_at: '2026-12-17' };
          if (state.lostResponse) throw new Error('Connection interrupted after commit');
          if (state.updateResponse) return { data: { user: state.updateResponse } };
          return { data: { user: state.user } };
        },
      },
    },
    async rpc(name, args) {
      assert.equal(name, 'email_link_challenge');
      state.claims.push(args);
      if (state.status) return { data: { status: state.status, retryAfterSeconds: 42 } };
      if (!args.p_verify) {
        state.proof = args.p_code_hash;
        return { data: { status: 'send' } };
      }
      return { data: { status: args.p_code_hash === state.proof ? 'verified' : 'invalid_code' } };
    },
  };
  const request = async (json, token = 'valid') => handle(new Request('https://backend.test/link-email', {
    method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(json),
  }), admin, 'test-service', async (email, code) => {
    state.sends.push({ email, code });
    if (state.failure) throw new Error('Rejected by provider for ' + email);
  });
  return { request, state };
}

test('linking authenticates the current owner and validates input before issuing a code', async () => {
  const { request, state } = fixture();
  assert.equal((await request({ email: address }, 'invalid')).status, 401);
  for (const body of [null, {}, { email: 'nobody' }, { email: state.user.email }, { email: address, code: 123456 }]) {
    assert.equal((await request(body)).status, 400);
  }
  assert.equal(state.claims.length, 0);
});

test('one verified mailbox is attached to the old UUID and Telegram can still sign in', async () => {
  const { request, state } = fixture();
  const result = await request({ email: '  ' + address.toUpperCase(), id: 'other' });
  assert.deepEqual(await result.json(), { status: 'sent' });
  const [{ email, code }] = state.sends;
  assert.equal(email, address);
  assert.match(code, /^\d{6}$/);
  assert.equal(state.claims[0].p_profile_id, 'existing');
  assert.match(state.claims[0].p_code_hash, /^[a-f0-9]{64}$/);
  assert.equal((await request({ email: 'other@example.test', code })).status, 400);
  assert.equal(state.updates.length, 0);
  assert.deepEqual(await (await request({ email, code })).json(), { status: 'linked' });
  assert.deepEqual(state.updates, [{ id: 'existing', attrs: { email, email_confirm: true } }]);
  state.status = 'linked';
  assert.equal((await request({ email, code })).status, 200);
  assert.equal(state.updates.length, 1);
  const session = await telegramSession({
    async getUserById() { return { data: { user: state.user } }; },
    async generateLink(args) {
      assert.equal(args.email, address);
      return { data: { user: state.user, properties: { hashed_token: 'same-owner' } } };
    },
  }, 'existing');
  assert.equal(session.tokenHash, 'same-owner');
});

test('conflicts, delivery errors and rate limits fail closed without leaking provider details', async () => {
  const { request, state } = fixture();
  for (const [status, http] of [['rate_limited', 429], ['forbidden', 403], ['email_unavailable', 409]]) {
    state.status = status;
    const response = await request({ email: address });
    assert.equal(response.status, http);
    assert.equal((await response.json()).error, status);
  }
  assert.equal(state.sends.length, 0);
  state.status = null;
  state.failure = true;
  const failure = await request({ email: address });
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), { error: 'unavailable' });
  state.failure = false;
  state.conflict = true;
  await request({ email: address });
  assert.equal((await request(state.sends.at(-1))).status, 409);
  assert.equal(state.user.email, 'telegram-123@users.reppy.invalid');
});

test('retry after a lost Auth response neither sends a new email nor updates the owner again', async () => {
  const { request, state } = fixture();
  await request({ email: address });
  state.lostResponse = true;
  assert.equal((await request(state.sends[0])).status, 503);
  assert.equal(state.user.email, address);
  state.status = 'linked';
  assert.deepEqual(await (await request({ email: address })).json(), { status: 'linked' });
  assert.equal(state.sends.length, 1);
  assert.equal(state.updates.length, 1);
});

test('first link never reports success for another UUID, another address or an unconfirmed email', async () => {
  const owner = { id: 'existing', email: address, email_confirmed_at: '2026-12-17' };
  for (const mismatch of [{ id: 'other' }, { email: 'other@example.test' }, { email_confirmed_at: null }]) {
    const { request, state } = fixture();
    state.updateResponse = { ...owner, ...mismatch };
    await request({ email: address });
    const response = await request(state.sends[0]);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'unavailable' });
  }
});

test('delivery sends the six-digit code to the requested mailbox only', async () => {
  await deliver(address, '012345', 'test-key', 'REPPY <login@example.test>', async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails');
    const payload = JSON.parse(init.body);
    assert.deepEqual(payload.to, [address]);
    assert.match(payload.text, /012345/);
    assert.match(payload.text, /10 минут/);
    return Response.json({});
  });
});
