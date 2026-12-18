import assert from 'node:assert/strict';
import test from 'node:test';
import { isAllowedTelegramRedirect, telegramAuthCorsHeaders } from '../supabase/functions/telegram-auth/redirects.ts';

const timeweb = 'https://temarmz-reppy-fd37.twc1.net';
const reppy = 'https://reppyapp.ru';

test('Telegram code exchange accepts the exact registered web and native callbacks', () => {
  assert.equal(isAllowedTelegramRedirect(`${reppy}/`), true);
  assert.equal(isAllowedTelegramRedirect(`${timeweb}/`), true);
  assert.equal(isAllowedTelegramRedirect('https://temarmz.github.io/REPPY/'), true);
  assert.equal(isAllowedTelegramRedirect('reppy://auth/telegram'), true);
});

test('Telegram CORS allows only the exact web origins', () => {
  const allowedOrigin = origin => telegramAuthCorsHeaders(new Request('https://backend.test/', {
    headers: { origin },
  })).get('Access-Control-Allow-Origin');
  for (const origin of [reppy, timeweb, 'https://temarmz.github.io']) assert.equal(allowedOrigin(origin), origin);
  for (const origin of [
    `${reppy}.evil.test`, `${reppy}/`, `${reppy}:8080`, 'http://reppyapp.ru', 'https://www.reppyapp.ru',
    `${timeweb}.evil.test`, `${timeweb}/`, 'reppy://auth/telegram', 'null',
  ]) {
    assert.equal(allowedOrigin(origin), null);
  }
});

test('Telegram callbacks reject lookalikes, arbitrary schemes, query strings and fragments', () => {
  for (const uri of [
    reppy, `${reppy}/?next=x`, `${reppy}/#invite`, `${reppy}.evil.test/`, `${reppy}@evil.test/`,
    'https://www.reppyapp.ru/', 'http://reppyapp.ru/', `${reppy}:8080/`, `${reppy}/REPPY/`,
    timeweb, `${timeweb}/REPPY/`, `${timeweb}/?next=x`, `${timeweb}/#invite`, `${timeweb}.evil.test/`,
    '', 'https://evil.test', 'https://temarmz.github.io.evil.test/REPPY/',
    'https://temarmz.github.io@evil.test/REPPY/', 'https://temarmz.github.io/REPPY/?next=https://evil.test',
    'https://temarmz.github.io/REPPY/#evil', 'https://temarmz.github.io/REPPY/other',
    'reppy://evil/telegram', 'reppy://auth/telegram?next=evil', 'reppy://auth/telegram#evil',
    'other://auth/telegram', 'reppy://auth/telegram/', 'http://temarmz.github.io/REPPY/',
  ]) assert.equal(isAllowedTelegramRedirect(uri), false, uri);
});
