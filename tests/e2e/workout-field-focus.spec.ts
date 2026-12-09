import { expect, test } from '@playwright/test';
import { createInitialState } from '../../app/reppy-data';

for (const mode of ['plan', 'active']) {
  test(`поле ${mode} остаётся над клавиатурой после фокуса и изменения viewport`, async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.reload();
    await page.getByRole('button', { name: 'Попробовать REPPY' }).click();
    await page.goto(mode === 'plan' ? '/#/trainer/assignments/assignment-artem-push-today/edit' : '/#/trainer/workout/assignment-artem-push-today');
    const field = page.locator('[data-route-active="true"] .active-exercise-card').last().getByLabel('КГ').last();
    await expect(field).toBeVisible();
    await field.focus();
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport!, 'height', { configurable: true, get: () => 420 });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expect.poll(async () => {
      const box = await field.boundingBox();
      return box!.y + box!.height;
    }).toBeLessThanOrEqual(397);
    await expect(field).toBeFocused();
    await field.fill('2.5');
    await expect(field).toHaveValue('2.5');
    const scrollBefore = await page.evaluate(() => document.querySelector('.page-wrap')!.scrollTop + window.scrollY);
    await page.evaluate(() => window.visualViewport!.dispatchEvent(new Event('resize')));
    await page.waitForTimeout(400);
    const scrollAfter = await page.evaluate(() => document.querySelector('.page-wrap')!.scrollTop + window.scrollY);
    expect(Math.abs(scrollBefore - scrollAfter)).toBeLessThanOrEqual(1);
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport!, 'height', { configurable: true, get: () => 844 });
      window.visualViewport!.dispatchEvent(new Event('resize'));
      (document.activeElement as HTMLElement).blur();
    });
    await expect.poll(async () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--workout-keyboard-space').trim())).toBe('');
  });
}

test('неизменённое поле подхода не создаёт повторное сохранение', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.reload();
  await page.getByRole('button', { name: 'Попробовать REPPY' }).click();
  await page.goto('/#/trainer/workout/assignment-artem-push-today');
  await expect(page.locator('.save-state')).toHaveText('Сохранено');
  const field = page.locator('[data-route-active="true"] .active-exercise-card').first().getByLabel('КГ').first();
  await expect(field).toBeVisible();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    (window as Window & { workoutSaveCount?: number }).workoutSaveCount = 0;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'reppy-demo-v0') (window as Window & { workoutSaveCount?: number }).workoutSaveCount!++;
      return original.call(this, key, value);
    };
  });
  await field.focus();
  await field.blur();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as Window & { workoutSaveCount?: number }).workoutSaveCount)).toBe(0);
  await expect(page.locator('.app-status-banner.saving')).toHaveCount(0);
});

for (const mode of ['plan', 'trainer', 'student', 'correction']) for (const width of [360, 390, 1280]) {
  test(`вся строка подхода видна при добавлении и вводе — ${mode}, ${width}`, async ({ page }, info) => {
    const data = createInitialState();
    data.loggedIn = true;
    data.role = mode === 'student' ? 'student' : 'trainer';
    const session = data.sessions.find(item => item.completedAt && item.studentId === 'artem')!;
    const route = mode === 'plan' ? 'trainer/assignments/assignment-artem-push-today/edit'
      : mode === 'correction' ? 'trainer/sessions/' + session.id + '/edit'
      : mode + '/workout/assignment-artem-push-today';
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(({ data, width }) => {
      localStorage.setItem('reppy-demo-v0', JSON.stringify(data));
      localStorage.setItem('reppy-ui:theme', width === 360 ? 'light' : 'dark');
    }, { data, width });
    await page.goto('/#/' + route);
    const cards = page.locator('[data-route-active="true"] .active-exercise-card');
    const middle = cards.nth(1);
    const add = middle.getByRole('button', { name: /^Добавить подход/ });
    await expect(add).toBeVisible();
    const initial = await middle.locator('.set-card').count();
    const last = middle.locator('.set-card').last();
    const visible = (row: typeof last) => row.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const toolbar = element.closest('main')!.querySelector('.workout-toolbar')!.getBoundingClientRect();
      const nav = document.querySelector('.bottom-nav');
      const viewport = window.visualViewport!;
      const bottom = nav?.getClientRects().length && getComputedStyle(nav).visibility !== 'hidden'
        ? Math.min(nav.getBoundingClientRect().top, viewport.height + viewport.offsetTop)
        : viewport.height + viewport.offsetTop;
      return rect.top >= Math.max(toolbar.bottom, viewport.offsetTop) + 12 && rect.bottom <= bottom - 12;
    });
    // Bring the plus just below the toolbar, so the added row would be hidden above it.
    await add.evaluate(button => {
      button.scrollIntoView({ block: 'start' });
      const wrap = button.closest('.page-wrap')!;
      const scroller = getComputedStyle(wrap).overflowY === 'auto' ? wrap : document.scrollingElement!;
      const header = button.closest('main')!.querySelector('.workout-toolbar')!;
      scroller.scrollTop -= header.getBoundingClientRect().bottom + 8;
    });
    for (let i = 1; i <= 3; i++) {
      await add.click();
      await expect(middle.locator('.set-card')).toHaveCount(initial + i);
      await expect.poll(() => visible(last)).toBe(true);
      await expect(page.locator('.set-card input:focus')).toHaveCount(0);
    }
    await page.screenshot({ path: info.outputPath('added.png') });
    const row = cards.last().locator('.set-card').last();
    const repeats = row.getByLabel('ПОВТОРЫ');
    const weight = row.getByLabel('КГ');
    await repeats.focus();
    const keyboard = async (height: number, top: number) => page.evaluate(({ height, top }) => {
      Object.defineProperties(window.visualViewport!, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: top },
      });
      window.visualViewport!.dispatchEvent(new Event('resize'));
      window.visualViewport!.dispatchEvent(new Event('scroll'));
    }, { height, top });
    if (width < 800) await keyboard(320, 38);
    await expect.poll(() => visible(row)).toBe(true);
    await repeats.fill('12');
    await weight.focus();
    if (width < 800) await keyboard(275, 0);
    await expect.poll(() => visible(row)).toBe(true);
    await weight.fill('37,5');
    await expect(weight).toBeFocused();
    await expect(weight).toHaveValue('37,5');
    await expect(repeats).toHaveValue('12');
    await page.screenshot({ path: info.outputPath('weight.png') });
    await weight.blur();
    await keyboard(800, 0);
    await expect.poll(() => visible(row)).toBe(true);
  });
}
