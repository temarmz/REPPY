import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { fileURLToPath } from 'node:url';
import { createInitialState, type DemoState } from '../../app/reppy-data';

declare global { interface Window { correctionQa: { writes: number; remote: (name: string, phase?: 'idle' | 'saving' | 'error', weight?: number) => void } } }

for (const [width, theme] of [[360, 'light'], [390, 'dark'], [1280, 'light']] as const) {
  test(`исправление результата сохраняет обе версии после перезагрузки: ${theme} ${width}`, async ({ page }, info) => {
    const data = createInitialState();
    data.loggedIn = true;
    const session = data.sessions.find(item => item.completedAt)!;
    const key = 'reppy-ui:draft:correction:demo:' + session.id;
    await page.setViewportSize({ width, height: width === 360 ? 568 : 800 });
    await page.addInitScript(({ data, theme }) => {
      if (!localStorage.getItem('reppy-demo-v0')) localStorage.setItem('reppy-demo-v0', JSON.stringify(data));
      localStorage.setItem('reppy-ui:theme', theme);
    }, { data, theme });
    await page.goto('/#/trainer/sessions/' + session.id + '/edit');
    const name = page.getByLabel('Название тренировки');
    const save = page.getByRole('button', { name: 'Сохранить исправления' });
    await name.fill('Моя версия');
    await page.getByLabel('КГ').first().fill('42,5');
    await expect(page.locator('.save-state')).toHaveText('Черновик');
    const readDraft = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null')?.value, key);
    await expect.poll(async () => (await readDraft())?.draft.results[0].actualWeight).toBe(42.5);
    const original = await readDraft();
    await page.evaluate(id => {
      const current: DemoState = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
      const session = current.sessions.find(item => item.id === id)!;
      session.workoutSnapshot.name = 'Версия с iPhone';
      session.results[0].actualWeight = 71;
      localStorage.setItem('reppy-demo-v0', JSON.stringify(current));
    }, session.id);
    await page.reload();
    const modal = page.getByRole('dialog', { name: 'Результат изменился' });
    await expect(modal.getByLabel('Мой черновик')).toHaveValue(/Моя версия[\s\S]*42,5 кг/);
    await expect(modal.getByLabel('Актуальный результат')).toHaveValue(/Версия с iPhone[\s\S]*71 кг/);
    await page.screenshot({ path: info.outputPath('compare.png') });
    await modal.getByRole('button', { name: 'Отмена' }).click();
    await expect(name).toHaveValue('Моя версия');
    expect(await readDraft()).toEqual(original);
    await save.click();
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await page.reload();
    await expect(modal).toBeVisible();
    const stored = () => page.evaluate((id) => {
      const current: DemoState = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
      return current.sessions.find(item => item.id === id)!;
    }, session.id);
    expect((await stored()).results[0].actualWeight).toBe(71);
    if (width === 360) {
      await modal.getByRole('button', { name: 'Загрузить актуальную версию' }).click();
      await expect(name).toHaveValue('Версия с iPhone');
      await expect(page.getByLabel('КГ').first()).toHaveValue('71');
      expect(await readDraft()).toBeUndefined();
      await page.reload();
      await expect(name).toHaveValue('Версия с iPhone');
    } else {
      await modal.getByRole('button', { name: 'Оставить мой черновик' }).click();
      await expect(name).toHaveValue('Моя версия');
      expect((await stored()).results[0].actualWeight).toBe(71);
      await page.reload();
      await expect(name).toHaveValue('Моя версия');
      await expect(modal).toHaveCount(0);
      await save.click();
      await expect(page.getByRole('heading', { name: 'МОЯ ВЕРСИЯ' })).toBeVisible();
      await expect.poll(readDraft).toBeUndefined();
      expect((await stored()).results[0].actualWeight).toBe(42.5);
    }
  });
}

test('live session refresh follows clean data but cannot rebase a correction without consent', async ({ page }) => {
  const bundle = await build({ configFile: false, publicDir: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, lib: { entry: fileURLToPath(new URL('../fixtures/session-correction-conflict.tsx', import.meta.url)), formats: ['iife'], name: 'CorrectionConflict' } } });
  const entry = (Array.isArray(bundle) ? bundle : [bundle]).flatMap(output => 'output' in output ? output.output : []).find(item => item.type === 'chunk' && item.isEntry);
  if (entry?.type !== 'chunk') throw new Error('Missing test bundle');
  await page.route('**/__qa_correction__', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><div id="root"></div><script>${entry.code.replaceAll('</script', '<\\/script')}</script>` }));
  await page.goto('/__qa_correction__');
  const name = page.getByLabel('Название тренировки');
  await page.evaluate(() => window.correctionQa.remote('Свежий результат'));
  await expect(name).toHaveValue('Свежий результат');
  const weight = page.getByLabel('КГ').first();
  const draftKey = () => page.evaluate(() => Object.keys(localStorage).find(key => key.includes('draft:correction:')));
  await weight.fill('44');
  await weight.blur();
  await expect.poll(draftKey).toBeTruthy();
  for (const phase of ['saving', 'error'] as const) {
    await page.evaluate(phase => window.correctionQa.remote('Свежий результат', phase, 44), phase);
    await expect(page.locator('.save-state')).toHaveText(phase === 'saving' ? 'Сохраняем…' : 'Не сохранено');
    expect(await draftKey()).toBeTruthy();
  }
  await page.evaluate(() => window.correctionQa.remote('Свежий результат', 'idle', 44));
  await expect.poll(draftKey).toBeUndefined();
  await page.evaluate(() => window.correctionQa.remote('Ещё один результат'));
  await expect(name).toHaveValue('Ещё один результат');
  await name.fill('Отредактировано');
  await page.evaluate(() => window.correctionQa.remote('Вторая версия'));
  const modal = page.getByRole('dialog', { name: 'Результат изменился' });
  await expect(modal.getByLabel('Актуальный результат')).toHaveValue(/^Вторая версия/);
  await modal.getByRole('button', { name: 'Отмена' }).click();
  await name.fill('Продолжил правку');
  await page.getByRole('button', { name: 'Сохранить исправления' }).click();
  await expect(modal.getByLabel('Мой черновик')).toHaveValue(/^Продолжил правку/);
  await modal.getByRole('button', { name: 'Оставить мой черновик' }).click();
  await page.evaluate(() => window.correctionQa.remote('Третья версия'));
  await expect(modal.getByLabel('Актуальный результат')).toHaveValue(/^Третья версия/);
  expect(await page.evaluate(() => window.correctionQa.writes)).toBe(0);
});

for (const action of ['save', 'discard', 'reload'] as const) {
  test(`newer correction in a second tab survives the first tab's ${action}`, async ({ page, context }) => {
    const data = createInitialState();
    data.loggedIn = true;
    const session = data.sessions.find(item => item.completedAt)!;
    const url = '/#/trainer/sessions/' + session.id + '/edit';
    const key = 'reppy-ui:draft:correction:demo:' + session.id;
    await page.addInitScript(data => {
      if (!localStorage.getItem('reppy-demo-v0')) localStorage.setItem('reppy-demo-v0', JSON.stringify(data));
    }, data);
    await page.goto(url);
    await page.getByLabel('Название тренировки').fill('Версия А');
    const stored = () => page.evaluate(key => localStorage.getItem(key), key);
    const beforeOpen = await stored();
    if (action === 'reload') {
      await page.evaluate(() => {
        const data: DemoState = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
        data.sessions.find(item => item.completedAt)!.workoutSnapshot.name = 'С сервера';
        localStorage.setItem('reppy-demo-v0', JSON.stringify(data));
      });
      await page.reload();
      await expect(page.getByRole('dialog', { name: 'Результат изменился' })).toBeVisible();
    }
    const second = await context.newPage();
    await second.goto(url);
    if (action === 'reload') await second.getByRole('button', { name: 'Отмена' }).click();
    await expect(second.getByLabel('Название тренировки')).toHaveValue('Версия А');
    expect(await stored()).toBe(beforeOpen);
    await second.getByLabel('Название тренировки').fill('Версия Б');
    const secondDraft = await stored();
    expect(secondDraft).toContain('Версия Б');
    await page.bringToFront();
    if (action === 'save') {
      await page.getByRole('button', { name: 'Сохранить исправления' }).click();
      await expect(page.getByRole('heading', { name: 'ВЕРСИЯ А' })).toBeVisible();
      await expect.poll(() => page.evaluate(() => localStorage.getItem('reppy-demo-v0'))).toContain('Версия А');
    } else if (action === 'discard') {
      await page.getByRole('button', { name: 'Вернуться назад' }).click();
      await page.getByRole('button', { name: 'Выйти без сохранения' }).click();
      await expect(page).not.toHaveURL(/\/edit$/);
    } else {
      await page.getByRole('button', { name: 'Загрузить актуальную версию' }).click();
      await expect(page.getByLabel('Название тренировки')).toHaveValue('С сервера');
    }
    expect(await stored()).toBe(secondDraft);
    await second.reload();
    if (action !== 'discard') await second.getByRole('button', { name: 'Отмена' }).click();
    await expect(second.getByLabel('Название тренировки')).toHaveValue('Версия Б');
    await second.close();
  });
}
