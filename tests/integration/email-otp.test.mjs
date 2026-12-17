import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL;
const mail = 'http://127.0.0.1:54324/api/v1/';
const client = (key = process.env.SUPABASE_ANON_KEY) => createClient(url, key, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function readCode(address) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const { messages } = await (await fetch(mail + 'messages', { redirect: 'error' })).json();
    const found = messages.find(message => message.To.some(to => to.Address === address));
    if (found) {
      const body = await (await fetch(mail + 'message/' + encodeURIComponent(found.ID), { redirect: 'error' })).json();
      const code = body.HTML.match(/<strong>\s*([0-9]{6})\s*<\/strong>/)?.[1];
      assert.ok(code, 'Mailpit must receive the six-digit REPPY template instead of a link');
      return code;
    }
    await delay(250);
  }
  assert.fail('Mailpit did not receive a REPPY email');
}

test('local Supabase sends both OTP templates and creates profiles only on explicit actions', async t => {
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(url).hostname), 'Local Supabase only');
  const admin = client(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const created = new Set();
  t.after(async () => {
    for (const id of created) await admin.auth.admin.deleteUser(id);
  });
  async function login(existing = false) {
    const supabase = client();
    const email = 'reppy-otp-' + crypto.randomUUID() + '@example.com';
    let original;
    if (existing) {
      const account = await admin.auth.admin.createUser({ email, email_confirm: true });
      assert.ifError(account.error);
      original = account.data.user.id;
      created.add(original);
    }
    const sent = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: !existing } });
    assert.ifError(sent.error);
    const token = await readCode(email);
    const verified = await supabase.auth.verifyOtp({ email, token, type: 'email' });
    assert.ifError(verified.error);
    const user = verified.data.user;
    created.add(user.id);
    assert.ok(user.email_confirmed_at);
    if (existing) assert.equal(user.id, original);
    const profile = await supabase.from('profiles').select('id').eq('id', user.id).maybeSingle();
    assert.ifError(profile.error);
    assert.equal(profile.data, null);
    return supabase;
  }

  await login(true);
  const trainer = await login();
  const registration = await trainer.rpc('register_email_trainer', { p_display_name: 'Тренер' });
  assert.ifError(registration.error);
  assert.equal(registration.data.role, 'trainer');
  const invite = await trainer.rpc('create_student_with_invitation', {
    p_name: 'Ученик', p_color: 'orange', p_timezone: 'Europe/Moscow',
  });
  assert.ifError(invite.error);
  const student = await login();
  const accepted = await student.rpc('accept_student_invitation', {
    p_token: invite.data.token, p_display_name: 'Александр',
  });
  assert.ifError(accepted.error);
  assert.equal(accepted.data.id, invite.data.relationshipId);
  assert.equal(accepted.data.status, 'active');
});
