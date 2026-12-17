import assert from 'node:assert/strict';
import test from 'node:test';
import { telegramSession } from '../supabase/functions/telegram-auth/session.ts';

function fixture(user) {
  return {
    async getUserById() { return { data: { user } }; },
    async updateUserById(id, attributes) {
      assert.equal(id, user.id);
      assert.equal(attributes.email_confirm, true);
      assert.equal(user.email, undefined);
      user.email = attributes.email;
      return { data: { user } };
    },
    async generateLink({ email }) {
      assert.equal(email, user.email);
      return { data: { user, properties: { hashed_token: 'token' } } };
    },
  };
}

test('linked Telegram login reuses the verified phone account across retries', async () => {
  const user = { id: 'account', phone: '79000000001', phone_confirmed_at: '2026-12-06' };
  const admin = fixture(user);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await telegramSession(admin, user.id), { tokenHash: 'token' });
    assert.equal(user.email, 'phone-account@users.reppy.invalid');
  }
});

test('Telegram token exchange rejects unconfirmed phones and mismatched owners', async () => {
  const user = { id: 'account', phone: '79000000001' };
  const admin = fixture(user);
  await assert.rejects(telegramSession(admin, user.id));
  assert.equal(user.email, undefined);
  user.email = 'telegram-1@users.reppy.invalid';
  await assert.rejects(telegramSession(admin, 'other'));
  admin.generateLink = async () => ({ data: { user: { id: 'other' }, properties: { hashed_token: 'wrong' } } });
  await assert.rejects(telegramSession(admin, user.id));
});
