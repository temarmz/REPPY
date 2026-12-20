import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractInvitationToken } from '../app/invitation-link.ts';
import { invitationUrl } from '../app/telegram-login.ts';

const domain = 'https://reppyapp.ru';
const timeweb = 'https://temarmz-reppy-fd37.twc1.net';
const token = 'az-_01'.repeat(8);

test('public invitations always use the canonical host, even if an old or unrelated site serves the app', (t) => {
  const previousWindow = globalThis.window;
  t.after(() => { globalThis.window = previousWindow; });
  for (const site of [domain + '/', timeweb + '/', 'https://temarmz.github.io/REPPY/', 'https://example.org/other/']) {
    globalThis.window = { location: new URL(site + '?from=email#/trainer') };
    assert.equal(invitationUrl(token), domain + '/#/invite/' + token);
    assert.equal(extractInvitationToken(invitationUrl(token)), token);
    assert.equal(extractInvitationToken('https://example.org/other/#/invite/' + token), null);
  }
});

test('local development preserves the current loopback server and path only', t => {
  const previousWindow = globalThis.window;
  t.after(() => { globalThis.window = previousWindow; });
  for (const site of ['http://localhost:5173/', 'http://127.0.0.1:4173/app/', 'https://[::1]:8080/']) {
    globalThis.window = { location: new URL(site + '#/trainer') };
    assert.equal(invitationUrl(token), site + '#/invite/' + token);
    assert.equal(extractInvitationToken(invitationUrl(token)), token);
    assert.equal(extractInvitationToken(domain + '/#/invite/' + token), token);
    assert.equal(extractInvitationToken('http://localhost:9999/#/invite/' + token), null);
    assert.equal(extractInvitationToken(site + 'other/#/invite/' + token), null);
  }
});

test('invitation input accepts current, legacy and native links, rejects lookalikes and extra paths', () => {
  for (const input of [token, domain + '/#/invite/' + token, timeweb + '/?from=message#/invite/' + token, 'https://temarmz.github.io/REPPY/#/invite/' + token, 'reppy://invite?token=' + token]) {
    assert.equal(extractInvitationToken(' ' + input + ' '), token);
  }
  for (const prefix of ['http://reppyapp.ru/', 'https://www.reppyapp.ru/', 'https://name@reppyapp.ru/',
    domain + '.example.org/', domain + '/other/', domain + ':5555/', timeweb + '.example.org/',
    timeweb + '/other/', timeweb + ':5555/', 'https://temarmz.github.io/', 'https://example.org/',
    'https://temarmz.github.io.example.org/REPPY/', 'http://localhost:5173/', 'http://127.0.0.1:4173/']) {
    assert.equal(extractInvitationToken(prefix + '#/invite/' + token), null);
  }
  for (const input of ['short', 'reppy://auth/telegram?token=' + token, domain + '/#/invite/' + token + '/other']) {
    assert.equal(extractInvitationToken(input), null);
  }
});
