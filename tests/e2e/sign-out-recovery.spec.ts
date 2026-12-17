import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type {} from '../fixtures/sign-out';

let bundle: string;
let styleUrl: string;
test.beforeAll(async () => {
  const result = await build({ configFile: false, publicDir: false, logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    plugins: [{ name: 'isolated-auth', enforce: 'pre', resolveId(source, importer) {
      if (source === './reppy-auth' && importer?.endsWith('/app/reppy-app.tsx')) {
        return fileURLToPath(new URL('../fixtures/sign-out-auth.ts', import.meta.url));
      }
      if (source === './supabase-client') return '\0isolated-supabase-client';
    }, load(id) {
      if (id === '\0isolated-supabase-client') {
        return `export const supabaseConfig = { enabled: false, url: '', anonKey: '' };
          export const phoneAuthEnabled = false;
          export function getSupabaseClient() { return null; }`;
      }
    } }],
    build: { write: false, minify: false, lib: { entry: fileURLToPath(new URL('../fixtures/sign-out.tsx', import.meta.url)), formats: ['iife'], name: 'SignOutQa' } } });
  const outputs = Array.isArray(result) ? result : [result];
  const entry = outputs.flatMap(output => 'output' in output ? output.output : []).find(item => item.type === 'chunk' && item.isEntry);
  if (entry?.type !== 'chunk') throw new Error('Missing sign-out fixture bundle');
  bundle = entry.code;
  const css = readdirSync(new URL('../../pages-dist/assets/', import.meta.url)).find(name => /^index-.*\.css$/.test(name));
  if (!css) throw new Error('Missing application styles');
  styleUrl = `/assets/${css}`;
});

for (const account of ['trainer', 'student', 'missing']) {
  for (const theme of account === 'missing' ? ['dark'] : ['dark', 'light']) {
    for (const [width, height] of [[320, 568], [390, 844], [440, 844], [844, 320], [1280, 800]]) {
      test(`logout failure stays actionable: ${account}, ${theme}, ${width}x${height}`, async ({ page }, testInfo) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.setViewportSize({ width, height });
        await page.addInitScript(theme => localStorage.setItem('reppy-ui:theme', theme), theme);
        await page.route('**/__qa_sign_out__?*', route => route.fulfill({ contentType: 'text/html', body:
          `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${styleUrl}"></head><body><div id="root"></div><script>${bundle.replaceAll('</script', '<\\/script')}</script></body></html>` }));
        await page.goto(`/__qa_sign_out__?account=${account}#/${account === 'student' ? 'student' : 'trainer'}/profile`);
        const exit = page.getByRole('button', { name: account === 'missing' ? 'Выйти' : 'Выйти из аккаунта', exact: true });
        await expect(exit).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await exit.click();
        if (account !== 'missing') {
          const confirmation = page.getByRole('alertdialog', { name: 'Выйти из аккаунта?', exact: true });
          await expect(confirmation).toBeVisible();
          expect(await page.evaluate(() => window.signOutQa.calls)).toBe(0);
          await confirmation.getByRole('button', { name: 'Остаться', exact: true }).click();
          await expect(confirmation).not.toBeVisible();
          expect(await page.evaluate(() => window.signOutQa.calls)).toBe(0);
          await exit.click();
          await confirmation.getByRole('button', { name: 'Выйти', exact: true }).click();
        }
        await expect.poll(() => page.evaluate(() => window.signOutQa.calls)).toBe(1);
        // Fail before testing loading UI too, so the original unhandled rejection is captured.
        await page.evaluate(() => window.signOutQa.fail());
        await expect(page.getByRole('alert')).toContainText('Не удалось выйти: соединение прервано.');
        await page.screenshot({ path: testInfo.outputPath('logout-error.png'), animations: 'disabled' });
        expect(errors).toEqual([]);
        await expect(exit).toBeEnabled();
        await exit.focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        await expect(exit).toBeFocused();
        await expect(exit).toHaveCSS('outline-style', 'solid');
        const bounds = await exit.boundingBox();
        expect(bounds!.height).toBeGreaterThanOrEqual(44);
        expect(bounds!.width).toBeGreaterThanOrEqual(44);
        await page.keyboard.press('Enter');
        if (account !== 'missing') {
          await page.getByRole('alertdialog', { name: 'Выйти из аккаунта?', exact: true })
            .getByRole('button', { name: 'Выйти', exact: true }).click();
        }
        const pending = page.getByRole('button', { name: 'Выходим…', exact: true });
        await expect(pending).toBeDisabled();
        await page.evaluate(() => {
          const button = Array.from(document.querySelectorAll('button')).find(button => button.textContent?.includes('Выходим'));
          button?.click(); button?.click();
        });
        expect(await page.evaluate(() => window.signOutQa.calls)).toBe(2);
        await expect(page.getByRole('alert')).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath('logout-pending.png'), animations: 'disabled' });
        await page.evaluate(() => window.signOutQa.succeed());
        await expect(page.getByRole('button', { name: account === 'missing' ? 'Получить код' : 'Войти в REPPY', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Выходим…', exact: true })).toHaveCount(0);
        expect(errors).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      });
    }
  }
}

async function openDraftRecovery(page: Page) {
  await page.addInitScript(() => localStorage.setItem('reppy-ui:theme', 'system'));
  await page.route('**/__qa_sign_out__?*', route => route.fulfill({ contentType: 'text/html', body:
    `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${styleUrl}"></head><body><div id="root"></div><script>${bundle.replaceAll('</script', '<\\/script')}</script></body></html>` }));
  await page.goto('/__qa_sign_out__?account=trainer#/restore-drafts');
  const theme = await page.evaluate(() => matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

test('earlier plans on this site require confirmation and a matching trainer', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openDraftRecovery(page);
  const prefix = 'reppy-ui:workout-draft:';
  const route = '/trainer/clients/artem/assign/new';
  const target = prefix + 'isolated-trainer:' + route;
  await page.evaluate(({ prefix, route }) => {
    const plan = { name: '', scheduledFor: '2026-11-10', scheduledTime: '18:00', format: 'in-person', exercises: [] };
    const raw = JSON.stringify({ savedAt: Date.now(), baseline: JSON.stringify(plan), value: { ...plan, name: 'Мой план' } });
    localStorage.setItem(prefix + route, raw);
    localStorage.setItem(prefix + '/trainer/clients/unknown/assign/new', raw);
    localStorage.setItem(prefix + 'other-account:' + route, raw);
  }, { prefix, route });
  const find = page.getByRole('button', { name: 'Найти планы в браузере' });
  await find.click();
  await expect(page.getByRole('status')).toHaveText('Можно перенести — 1.');
  expect(await page.evaluate(key => localStorage.getItem(key), target)).toBeNull();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  const confirm = page.getByRole('button', { name: 'Перенести в этот аккаунт' });
  await confirm.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('restore-local.png'), fullPage: true, animations: 'disabled' });
  await confirm.click();
  await expect(page.getByRole('status')).toHaveText('Перенесено — 1. Открой нужную форму и проверь данные перед сохранением.');
  for (const key of [prefix + route, target]) expect(await page.evaluate(key => localStorage.getItem(key), key)).toContain('Мой план');
  await page.reload();
  await find.click();
  await expect(page.getByRole('status')).toContainText('Подходящих черновиков нет');
  await expect(confirm).toBeDisabled();
  await page.goto('/__qa_sign_out__?account=student#/restore-drafts');
  await expect(page.getByRole('heading', { name: 'Перенос черновиков' })).toBeVisible();
  await expect(find).toHaveCount(0);
});

test('legacy export excludes auth and restores only eligible drafts without overwriting current work', async ({ context, page }, info) => {
  const legacy = 'https://temarmz.github.io/REPPY/';
  await context.route(legacy + '**', route => route.fulfill({ status: 404, contentType: 'text/html', body: '<!doctype html><title>404</title>' }));
  await page.goto(legacy);
  const old = 'reppy-ui:draft:invite-student:isolated-trainer:new';
  await page.evaluate(key => {
    localStorage.setItem('sb-private-auth-token', 'excluded');
    localStorage.setItem('reppy-telegram-oidc', 'excluded');
    localStorage.setItem(key, JSON.stringify({ savedAt: 1, value: { name: 'Локальная копия' } }));
    localStorage.setItem('reppy-ui:draft:invite-student:another-account:new', JSON.stringify({ savedAt: 1, value: { name: 'Другой тренер' } }));
    localStorage.setItem('reppy-notes-drafts-v1:isolated-trainer', '{}');
    const plan = { name: '', scheduledFor: '2026-11-10', scheduledTime: '18:00', format: 'in-person', exercises: [] };
    const draft = JSON.stringify({ savedAt: 1, baseline: JSON.stringify(plan), value: { ...plan, name: 'План с прежнего сайта', scheduledFor: '2027-01-02' } });
    localStorage.setItem('reppy-ui:workout-draft:/trainer/clients/artem/assign/new', draft);
    localStorage.setItem('reppy-ui:workout-draft:/trainer/assignments/assignment-artem-push-today/edit', draft);
  }, old);
  page.once('dialog', dialog => dialog.accept());
  const download = page.waitForEvent('download');
  await page.addScriptTag({ path: 'scripts/export-pages-drafts.js' });
  const file = await (await download).path();
  const exported = await readFile(file, 'utf8');
  expect(exported).not.toContain('excluded');
  expect(await page.evaluate(key => localStorage.getItem(key), old)).toContain('Локальная копия');

  await openDraftRecovery(page);
  await page.setViewportSize({ width: 360, height: 800 });
  const input = page.getByLabel('Файл с черновиками');
  await input.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(page.getByRole('alert')).toContainText('Не удалось прочитать файл');
  await input.setInputFiles(file);
  await expect(page.getByRole('status')).toContainText('Можно перенести — 2. Пропущено — 3.');
  await page.screenshot({ path: info.outputPath('restore.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Перенести в этот аккаунт' }).click();
  await expect(page.getByRole('status')).toContainText('Перенесено — 2');
  expect(await page.evaluate(key => localStorage.getItem(key), old)).toContain('Локальная копия');
  expect(await page.evaluate(() => localStorage.getItem('reppy-notes-drafts-v1:isolated-trainer'))).toBeNull();
  await page.reload();
  await input.setInputFiles(file);
  await expect(page.getByRole('status')).toContainText('Подходящих черновиков нет');
  await page.goto('/__qa_sign_out__?account=trainer#/trainer/clients/invite');
  await expect(page.getByLabel('Имя ученика')).toHaveValue('Локальная копия');
  await page.goto('/__qa_sign_out__?account=trainer#/trainer/clients/artem/assign/new');
  await expect(page.locator('#new-assignment-name')).toHaveValue('План с прежнего сайта');
  await page.reload();
  await expect(page.locator('#new-assignment-name')).toHaveValue('План с прежнего сайта');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('reppy-ui:workout-draft:isolated-trainer:/trainer/clients/artem/assign/new')!).value.scheduledFor)).toBe('2027-01-02');
});
