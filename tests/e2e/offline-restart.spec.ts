import { test, expect } from '@playwright/test';
import { build, preview } from 'vite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('installed shell opens a hosted workout offline after closing the tab, then replays only the edited progress', async ({ context, page }, info) => {
  test.setTimeout(75000);
  const outDir = await mkdtemp(join(tmpdir(), 'reppy-offline-'));
  const config = {
    configFile: 'vite.pages.config.ts', envFile: false as const, logLevel: 'silent' as const,
    define: { 'import.meta.env.VITE_SUPABASE_URL': '"https://qa.invalid"', 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '"fake"' },
    build: { outDir },
  };
  await build(config);
  const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } });
  try {
    const url = server.resolvedUrls!.local[0];
    const role = 'student', user = { id: 'account' };
    const session = { access_token: 'header.payload.signature', refresh_token: 'refresh', expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user };
    const id = '00000000-0000-4000-8000-000000000001';
    const exerciseId = '00000000-0000-4000-8000-000000000002';
    const instance = '00000000-0000-4000-8000-000000000003';
    const systemId = '00000000-0000-4000-8000-000000000004';
    const createdAt = new Date().toISOString();
    const workout = { id: 'test', name: 'Проверка без сети', createdAt, exercises: [
      { id: instance, exerciseId, name: 'Приседания', loadMode: 'external', measureType: 'reps', plannedSets: [{ targetReps: 8, targetWeight: 10 }] },
    ] };
    const active = { id, assignment_id: 'lesson', workout_snapshot: workout, recorded_by_role: role, started_at: createdAt, completed_at: null, revision: 1 };
    let results = [{ session_id: id, exercise_instance_id: instance, set_number: 1, actual_reps: 8, actual_weight: 10, completed: false }];
    const writes: string[] = [];
    let disconnected = false;
    await page.addInitScript(session => {
      if (!localStorage.getItem('sb-qa-auth-token')) localStorage.setItem('sb-qa-auth-token', JSON.stringify(session));
    }, session);
    await context.route('https://qa.invalid/**', async route => {
      // Playwright route.fulfill bypasses the browser's network emulation.
      if (disconnected) return route.abort('internetdisconnected');
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/profiles')) return route.fulfill({ json: [{ id: user.id, role, display_name: 'Тест' }] });
      if (path.endsWith('/trainer_student_relationships')) return route.fulfill({ json: [{ id: 'relation', student_id: 'child', trainer_id: 'teacher', status: 'active', color: 'lime' }] });
      if (path.endsWith('/students')) return route.fulfill({ json: [{ id: 'child', account_id: user.id, name: 'Тест' }] });
      if (path.endsWith('/exercise_definitions')) return route.fulfill({ json: [
        { id: systemId, owner_id: null, archived_at: null, slug: 'new-row', name: 'Тяга блока сидя',
          primary_muscle: 'Спина', muscle_groups: ['Спина'], equipment: 'Блок', measure_type: 'reps', load_mode: 'external' },
      ] });
      if (path.endsWith('/assignments')) return route.fulfill({ json: [{ id: 'lesson', relationship_id: 'relation', assigned_at: createdAt,
        scheduled_for: createdAt.slice(0, 10), format: 'online', status: 'assigned', workout_snapshot: workout, revision: 1 }] });
      if (path.endsWith('/workout_sessions')) return route.fulfill({ json: [active] });
      if (path.endsWith('/set_results')) return route.fulfill({ json: results });
      if (path.includes('/rpc/')) writes.push(path.split('/').pop()!);
      if (path.endsWith('/save_session_progress')) {
        const body = route.request().postDataJSON();
        expect(body).toMatchObject({ p_session_id: id, p_expected_revision: active.revision });
        active.revision++;
        active.workout_snapshot = body.p_workout_snapshot;
        results = body.p_results.map((row: Record<string, unknown>) => ({ session_id: id, exercise_instance_id: row.exerciseInstanceId,
          set_number: row.setNumber, actual_reps: row.actualReps, actual_weight: row.actualWeight, completed: row.completed }));
        return route.fulfill({ json: active });
      }
      return route.fulfill({ json: [] });
    });
    const target = url + '#/student/workout/lesson';
    await page.goto(target);
    await expect(page.locator('.set-card')).toHaveCount(1);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    disconnected = true;
    await context.setOffline(true);
    await page.getByRole('button', { name: /Добавить подход/ }).click();
    await page.locator('.set-card input[inputmode=numeric]').first().fill('37');
    await page.close();
    const second = await context.newPage();
    // The network emulator blocks requests, but a newly created Chromium
    // renderer needs the offline state applied to its navigator separately.
    const cdp = await context.newCDPSession(second);
    const network = (offline: boolean) => cdp.send('Network.overrideNetworkState',
      { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await second.goto(target, { waitUntil: 'commit' });
    await network(true);
    expect(await second.evaluate(() => navigator.onLine)).toBe(false);
    // The asset preload fallback alone can take 5.5 seconds on cold start.
    await expect(second.locator('.set-card')).toHaveCount(2, { timeout: 20000 });
    await expect(second.locator('.set-card input[inputmode=numeric]').first()).toHaveValue('37');
    await expect(second.getByRole('button', { name: 'Завершить тренировку' })).toBeDisabled();
    await expect(second.getByText('Сохранено', { exact: true })).toHaveCount(0);
    await second.screenshot({ path: info.outputPath('offline-reopened.png'), animations: 'disabled' });
    const banner = await second.locator('.app-status-banner').boundingBox();
    expect(banner!.y + banner!.height).toBeLessThanOrEqual((await second.locator('.active-workout-overview').boundingBox())!.y);
    await second.getByRole('button', { name: 'Добавить упражнение', exact: true }).click();
    const picker = second.getByRole('dialog', { name: 'Добавить упражнения' });
    await expect(picker.locator('.picker-exercise-row')).toHaveCount(1);
    await second.screenshot({ path: info.outputPath('offline-picker.png'), animations: 'disabled' });
    await picker.getByRole('button', { name: 'Добавить Тяга блока сидя' }).click();
    await picker.getByRole('button', { name: 'Готово' }).click();
    // Restart offline again to replay one combined draft (sets + exercise).
    await second.reload({ waitUntil: 'commit' });
    await network(true);
    await expect(second.getByRole('heading', { name: 'Тяга блока сидя' })).toBeVisible({ timeout: 20000 });
    expect(writes).toEqual([]);
    disconnected = false;
    await context.setOffline(false);
    await network(false);
    await expect(second.locator('.save-state')).toHaveText('Сохранено', { timeout: 10000 });
    await second.reload();
    await expect(second.locator('.set-card')).toHaveCount(2);
    expect(active.workout_snapshot.exercises[1].exerciseId).toBe(systemId);
    await expect(second.getByRole('heading', { name: 'Тяга блока сидя' })).toBeVisible();
    await expect(second.locator('.set-card input[inputmode=numeric]').first()).toHaveValue('37');
    expect(writes).toEqual(['save_session_progress']);
    expect(results).toHaveLength(2);
    expect(results[0].actual_reps).toBe(37);
    const cached = await second.evaluate(async () => (await Promise.all((await caches.keys()).map(async key =>
      (await (await caches.open(key)).keys()).map(request => request.url)))).flat());
    expect(cached.some(item => item.endsWith('/index.html'))).toBe(true);
    expect(cached.every(item => item.startsWith(url) && !item.includes('?') && !item.endsWith('/release.json'))).toBe(true);

    // Wi-Fi connected but the API is unreachable, and there are no edits to
    // trigger the write queue. The local view still needs an explicit retry.
    disconnected = true;
    await second.reload();
    expect(await second.evaluate(() => navigator.onLine)).toBe(true);
    await expect(second.getByText('Нет связи с сервером', { exact: true })).toBeVisible({ timeout: 45000 });
    await expect(second.locator('.save-state')).toHaveText('Черновик');
    await expect(second.getByRole('button', { name: 'Завершить тренировку' })).toBeDisabled();
    await second.screenshot({ path: info.outputPath('server-down.png'), animations: 'disabled' });
    disconnected = false;
    await second.getByRole('button', { name: 'Повторить', exact: true }).click();
    await expect(second.getByRole('button', { name: 'Завершить тренировку' })).toBeEnabled();
    await expect(second.locator('.save-state')).toHaveText('Сохранено');
    expect(writes).toEqual(['save_session_progress']);
  } finally {
    await server.close();
    await rm(outDir, { recursive: true, force: true });
  }
});

test('a new release replaces only the app shell and survives offline reload', async ({ context, page }) => {
  const outDir = await mkdtemp(join(tmpdir(), 'reppy-update-'));
  const config = { configFile: 'vite.pages.config.ts', envFile: false as const, logLevel: 'silent' as const, build: { outDir } };
  const oldAttempt = process.env.GITHUB_RUN_ATTEMPT;
  const deploy = async (version: string) => {
    process.env.GITHUB_RUN_ATTEMPT = version;
    try { await build(config); }
    finally {
      if (oldAttempt === undefined) delete process.env.GITHUB_RUN_ATTEMPT;
      else process.env.GITHUB_RUN_ATTEMPT = oldAttempt;
    }
  };
  await deploy('qa-first');
  const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } });
  try {
    const url = server.resolvedUrls!.local[0];
    await page.goto(url);
    const previous = await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      await caches.open('another-app');
      localStorage.setItem('test-unsaved', 'keep');
      return document.querySelector<HTMLScriptElement>('script[type="module"]')!.src;
    });
    await deploy('qa-second');
    const next = await page.evaluate(async () => {
      const response = await fetch('release.json', { cache: 'no-store' });
      await (await navigator.serviceWorker.ready).update();
      return (await response.json()).release;
    });
    expect(next).toMatch(/-qa-second$/);
    await expect.poll(() => page.evaluate(() => caches.keys().then(keys => keys.sort()))).toEqual(['another-app', 'reppy-shell:' + url + ':' + next]);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Попробовать REPPY' })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('test-unsaved'))).toBe('keep');
    expect(await page.locator('script[type="module"]').first().evaluate(element => (element as HTMLScriptElement).src)).not.toBe(previous);
  } finally {
    await server.close();
    await rm(outDir, { recursive: true, force: true });
  }
});
