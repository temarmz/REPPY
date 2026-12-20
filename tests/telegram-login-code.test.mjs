import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const env = {
  SUPABASE_URL: 'https://backend.test', SUPABASE_SERVICE_ROLE_KEY: 'test-service',
  TELEGRAM_BOT_TOKEN: 'test-bot', TELEGRAM_WEBHOOK_SECRET: 'test-webhook',
};
const origin = 'https://reppyapp.ru';
const user = { id: '00000000-0000-4000-8000-000000000042', email: 'account@example.test' };
const verifier = Buffer.alloc(32, 42).toString('base64url');
const digest = createHash('sha256').update(verifier).digest();
const challenge = digest.toString('hex');
const command = '/start login_' + digest.toString('base64url');

// Keep the handlers, Web Crypto, Supabase SDK and session issuance real.
// Only resolve Deno's import paths and substitute the external I/O.
async function loadHandler(name, testName) {
  const file = new URL(`../supabase/functions/${name}/index.ts`, import.meta.url);
  const source = (await readFile(file, 'utf8'))
    .replace('jsr:@supabase/supabase-js@2', import.meta.resolve('@supabase/supabase-js'))
    .replace(/from '(\.[^']+)'/g, (_, path) => `from '${new URL(path, file).href}'`);
  let handler;
  globalThis.Deno.serve = fn => { handler = fn; };
  const body = Buffer.from(stripTypeScriptTypes(source)).toString('base64');
  await import(`data:text/javascript;base64,${body}#${encodeURIComponent(testName)}`);
  return (payload, headers) => handler(new Request(`${env.SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST', headers, body: JSON.stringify(payload),
  }));
}

async function fixture(t, { linked = true, allowed = true, linkOwner = user.id } = {}) {
  const previous = globalThis.Deno;
  t.after(() => { globalThis.Deno = previous; });
  globalThis.Deno = { env: { get: key => env[key] } };
  const messages = [], issues = [], attempts = [], limits = [], auth = [], unexpected = [];
  t.after(() => assert.deepEqual(unexpected, []));
  let issued, spent = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    if (String(url) === 'https://api.telegram.org/bottest-bot/sendMessage') {
      messages.push(body);
      return Response.json({ ok: true });
    }
    switch (String(url)) {
      case env.SUPABASE_URL + '/rest/v1/rpc/issue_telegram_login_code':
        issues.push(body);
        if (!linked || issued) return Response.json(false);
        issued = body;
        return Response.json(true);
      case env.SUPABASE_URL + '/rest/v1/rpc/consume_telegram_auth_rate_limit':
        limits.push(body);
        return Response.json({ allowed });
      case env.SUPABASE_URL + '/rest/v1/rpc/consume_telegram_login_code':
        attempts.push(body);
        if (spent || !issued || body.p_challenge !== issued.p_challenge || body.p_code_hash !== issued.p_code_hash) {
          return Response.json(null);
        }
        spent = true;
        return Response.json(user.id);
      case env.SUPABASE_URL + '/auth/v1/admin/users/' + user.id:
        auth.push('lookup');
        return Response.json(user);
      case env.SUPABASE_URL + '/auth/v1/admin/generate_link':
        auth.push(body);
        return Response.json({ ...user, id: linkOwner, hashed_token: 'session-hash' });
      default:
        unexpected.push(String(url));
        return Response.json({}, { status: 400 });
    }
  });
  const webhook = await loadHandler('telegram-webhook', t.name);
  const login = await loadHandler('telegram-login-code', t.name);
  const start = ({ secret = env.TELEGRAM_WEBHOOK_SECRET, type = 'private', chat = 42, text = command } = {}) =>
    webhook({ message: { text, chat: { id: chat, type }, from: { id: 42, first_name: 'Student' } } },
      { 'x-telegram-bot-api-secret-token': secret });
  const confirm = (code, key = verifier) => login({ code, verifier: key }, { origin, 'cf-connecting-ip': '192.0.2.7' });
  const requestCode = async () => {
    assert.equal((await start()).status, 200);
    const code = messages.at(-1)?.text.match(/<code>(\d{8})<\/code>/)?.[1];
    assert.ok(code, 'private message includes an eight-digit code');
    return code;
  };
  return { start, confirm, requestCode, messages, issues, attempts, limits, auth };
}

test('bot and browser use the same SHA-256 challenge and HMAC, issuing one session for the linked UUID', async t => {
  const f = await fixture(t);
  const code = await f.requestCode();
  const hash = createHmac('sha256', env.TELEGRAM_WEBHOOK_SECRET)
    .update(`reppy:telegram-login:v1:${challenge}:${code}`).digest('hex');
  assert.deepEqual(f.issues, [{ p_challenge: challenge, p_code_hash: hash, p_telegram_user_id: 42 }]);
  assert.equal(f.messages[0].chat_id, 42);
  assert.match(f.messages[0].text, /5 минут/);
  assert.equal(f.messages[0].reply_markup, undefined);
  assert.deepEqual(f.auth, []);

  const result = await f.confirm(code);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
  assert.equal(result.headers.get('Access-Control-Allow-Origin'), origin);
  assert.deepEqual(await result.json(), { tokenHash: 'session-hash' });
  assert.deepEqual(f.attempts, [{ p_challenge: challenge, p_code_hash: hash }]);
  assert.deepEqual(f.limits, [{
    p_key: createHash('sha256').update('telegram-login-code:192.0.2.7').digest('hex'),
    p_limit: 20, p_window_seconds: 300, p_block_seconds: 300,
  }]);
  const replay = await f.confirm(code);
  assert.equal(replay.status, 400);
  assert.deepEqual(await replay.json(), { error: 'invalid_code' });
  assert.deepEqual(f.auth, ['lookup', { type: 'magiclink', email: user.email }]);
});

test('invalid webhook secret, group chats and mismatched private chats cannot request or receive a code', async t => {
  const f = await fixture(t);
  assert.equal((await f.start({ secret: 'fake-webhook' })).status, 401);
  assert.equal((await f.start({ type: 'group' })).status, 200);
  assert.equal((await f.start({ chat: 43 })).status, 200);
  assert.deepEqual(f.messages, []);
  await f.start({ text: command.slice(0, -1) + '!' });
  assert.deepEqual(f.issues, []);
  assert.doesNotMatch(f.messages[0].text, /\d{8}/);
});

test('unlinked Telegram receives no code and an unknown challenge cannot open a session', async t => {
  const f = await fixture(t, { linked: false });
  assert.equal((await f.start()).status, 200);
  assert.equal(f.issues.length, 1);
  assert.doesNotMatch(f.messages[0].text, /\d{8}/);
  const unknown = await f.confirm('00000000');
  assert.equal(unknown.status, 400);
  assert.deepEqual(await unknown.json(), { error: 'invalid_code' });
  assert.deepEqual(f.auth, []);
});

test('a different browser or wrong code cannot use a pending login, and duplicate start preserves the original code', async t => {
  const f = await fixture(t);
  const code = await f.requestCode();
  assert.equal((await f.start()).status, 200);
  assert.doesNotMatch(f.messages[1].text, /\d{8}/);
  const wrong = code === '00000000' ? '00000001' : '00000000';
  for (const result of [await f.confirm(code, 'b'.repeat(43)), await f.confirm(wrong)]) {
    assert.equal(result.status, 400);
    assert.deepEqual(await result.json(), { error: 'invalid_code' });
  }
  assert.notEqual(f.attempts[0].p_challenge, challenge);
  assert.equal(f.attempts[1].p_challenge, challenge);
  assert.notEqual(f.attempts[1].p_code_hash, f.issues[0].p_code_hash);
  assert.deepEqual(f.auth, []);
  assert.equal((await f.confirm(code)).status, 200);
});

test('malformed input and IP rate limits stop before consuming the code', async t => {
  const f = await fixture(t, { allowed: false });
  const code = await f.requestCode();
  assert.equal((await f.confirm(code, verifier.slice(1))).status, 400);
  assert.equal((await f.confirm('1234567x')).status, 400);
  assert.equal(f.limits.length, 0);
  const limited = await f.confirm(code);
  assert.equal(limited.status, 429);
  assert.deepEqual(await limited.json(), { error: 'rate_limited' });
  assert.equal(f.limits.length, 1);
  assert.deepEqual(f.attempts, []);
  assert.deepEqual(f.auth, []);
});

test('a mismatched Supabase link owner cannot receive a token or reuse the spent code', async t => {
  const f = await fixture(t, { linkOwner: '00000000-0000-4000-8000-000000000043' });
  const code = await f.requestCode();
  const result = await f.confirm(code);
  assert.equal(result.status, 500);
  assert.equal(result.headers.get('Access-Control-Allow-Origin'), origin);
  assert.doesNotMatch(await result.text(), /session-hash|tokenHash/);
  assert.equal((await f.confirm(code)).status, 400);
  assert.equal(f.auth.length, 2);
});
