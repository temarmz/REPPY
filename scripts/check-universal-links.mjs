import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

const path = '/.well-known/apple-app-site-association';
const expected = JSON.parse(await readFile('public' + path, 'utf8'));
const live = process.argv[2] === '--live';
const domain = 'reppyapp.ru';
const entitlements = await readFile('ios/REPPY/Resources/REPPY.entitlements', 'utf8');
assert.ok(entitlements.includes('<string>applinks:' + domain + '</string>'), 'Missing invitation domain in iOS entitlements');
assert.ok(expected.applinks.details.some(rule =>
  rule.appIDs.includes('ET76457F38.app.reppy.ios') &&
  rule.components.some(item => item['/'] === '/' && item['#'] === '/invite/*' && !item.exclude)
), 'Missing iOS invitation rule');

async function load(cdn = false) {
  if (!live) return JSON.parse(await readFile('pages-dist' + path, 'utf8'));
  const response = await fetch(cdn ? 'https://app-site-association.cdn-apple.com/a/v1/' + domain : 'https://' + domain + path, {
    redirect: 'manual', signal: AbortSignal.timeout(15000),
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== 200 || (type !== 'application/json' && (cdn || type))) {
    throw new Error(`Expected HTTP 200 application/json at ${path}, got ${response.status} ${type ?? '(no Content-Type)'}`);
  }
  // Timeweb serves extensionless files without a MIME type. Require actual
  // Apple ingestion in that case, as well as an exact match at the origin.
  if (!type) {
    console.warn('Origin missing Content-Type, checking Apple CDN');
    assert.deepEqual(await load(true), expected, 'Apple CDN association differs');
  }
  return response.json();
}

try {
  assert.ok(isDeepStrictEqual(await load(), expected), 'Published association differs from the app configuration');
  console.log('Universal Links configuration OK:', live ? domain : 'pages-dist');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
