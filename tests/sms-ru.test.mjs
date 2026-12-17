import test from 'node:test';
import assert from 'node:assert/strict';
import { deliver } from '../supabase/functions/send-sms/provider.ts';

const to = '79000000001';
const sms = { phone: '+' + to, otp: '001234' };

test('SMS.RU receives only the signed destination and OTP in the POST body', async () => {
  for (const payload of [{ sms, user: { phone: '79000000002' } }, { sms: { otp: sms.otp }, user: { phone: to } }]) {
    await deliver(payload, 'secret', 'REPPY', async (url, { method, body, redirect }) => {
      assert.equal(url, 'https://sms.ru/sms/send');
      assert.equal(method, 'POST');
      assert.equal(redirect, 'error');
      assert.equal(body.get('to'), to);
      assert.equal(body.get('from'), 'REPPY');
      assert.equal(body.get('api_id'), 'secret');
      assert.match(body.get('msg'), /001234/);
      return Response.json({ status: 'OK', sms: { [to]: { status: 'OK' } } });
    });
  }
});

test('invalid OTP, foreign or ambiguous numbers never reach the gateway', async () => {
  let calls = 0;
  for (const payload of [{ sms: { ...sms, otp: '12345' } }, { sms: { ...sms, phone: '+77000000001' } },
    { sms: { ...sms, phone: to + ',' + to } }, { sms: { otp: sms.otp }, user: { phone: to, phone_change: '79000000002' } }]) {
    await assert.rejects(deliver(payload, 'key', undefined, async () => { calls++; }));
  }
  assert.equal(calls, 0);
});

test('gateway acceptance requires success for the specific recipient', async () => {
  for (const response of [new Response('', { status: 503 }), Response.json({ status: 'OK', sms: { [to]: { status: 'ERROR' } } })]) {
    await assert.rejects(deliver({ sms }, 'key', undefined, async () => response));
  }
});
