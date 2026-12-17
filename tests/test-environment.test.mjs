import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

for (const [command, error] of [
  ['scripts/run-auth-integration.mjs', 'Hosted integration tests are disabled'],
  ['scripts/reset-test-accounts.mjs', 'Сброс тестовых аккаунтов доступен только локально'],
]) {
  test(command + ' blocks the live project even if called preview', () => {
    const live = 'https://jpsyweztxrhcuxezoeej.supabase.co';
    const noNetwork = encodeURIComponent('globalThis.fetch = async () => { throw Error("Unexpected network access") }');
    const result = spawnSync(process.execPath, ['--import=data:text/javascript,' + noNetwork, command], {
      encoding: 'utf8',
      env: {
        SUPABASE_URL: live, REPPY_PREVIEW_SUPABASE_URL: live, REPPY_INTEGRATION_TARGET: 'preview',
        SUPABASE_ANON_KEY: 'dummy', SUPABASE_SERVICE_ROLE_KEY: 'dummy', REPPY_TEST_ACCOUNT_EMAILS: 'fake@example.test',
      },
    });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(error), result.stderr);
  });
}
