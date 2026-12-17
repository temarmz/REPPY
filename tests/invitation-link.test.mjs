import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractInvitationToken } from '../app/invitation-link.ts';

test('invitation input accepts current, legacy and native links, rejects lookalikes and extra paths', () => {
  const token = 'az-_01'.repeat(8);
  const site = 'https://temarmz-reppy-fd37.twc1.net';
  for (const input of [token, site + '/#/invite/' + token, 'https://temarmz.github.io/REPPY/#/invite/' + token, 'reppy://invite?token=' + token]) {
    assert.equal(extractInvitationToken(' ' + input + ' '), token);
  }
  for (const prefix of [site + '.example.org/', site + '/other/', site + ':5555/', 'https://temarmz.github.io/', 'https://example.org/']) {
    assert.equal(extractInvitationToken(prefix + '#/invite/' + token), null);
  }
  for (const input of ['short', 'reppy://auth/telegram?token=' + token, site + '/#/invite/' + token + '/other']) {
    assert.equal(extractInvitationToken(input), null);
  }
});
