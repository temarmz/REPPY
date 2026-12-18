import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractInvitationToken } from '../app/invitation-link.ts';
import { invitationUrl } from '../app/telegram-login.ts';

const domain = 'https://reppyapp.ru';
const timeweb = 'https://temarmz-reppy-fd37.twc1.net';
const token = 'az-_01'.repeat(8);

test('Timeweb and reppyapp.ru generate iPhone-compatible invitations and accept both hosts', (t) => {
  const previousWindow = globalThis.window;
  t.after(() => { globalThis.window = previousWindow; });
  for (const site of [domain, timeweb]) {
    globalThis.window = { location: new URL(site + '/#/trainer') };
    assert.equal(invitationUrl(token), timeweb + '/#/invite/' + token);
    for (const origin of [domain, timeweb]) {
      assert.equal(extractInvitationToken(origin + '/#/invite/' + token), token);
    }
  }
});

test('invitation input accepts current, legacy and native links, rejects lookalikes and extra paths', () => {
  for (const input of [token, domain + '/#/invite/' + token, timeweb + '/#/invite/' + token, 'https://temarmz.github.io/REPPY/#/invite/' + token, 'reppy://invite?token=' + token]) {
    assert.equal(extractInvitationToken(' ' + input + ' '), token);
  }
  for (const prefix of ['http://reppyapp.ru/', 'https://www.reppyapp.ru/', 'https://name@reppyapp.ru/',
    domain + '.example.org/', domain + '/other/', domain + ':5555/', timeweb + '.example.org/',
    timeweb + '/other/', timeweb + ':5555/', 'https://temarmz.github.io/', 'https://example.org/']) {
    assert.equal(extractInvitationToken(prefix + '#/invite/' + token), null);
  }
  for (const input of ['short', 'reppy://auth/telegram?token=' + token, domain + '/#/invite/' + token + '/other']) {
    assert.equal(extractInvitationToken(input), null);
  }
});
