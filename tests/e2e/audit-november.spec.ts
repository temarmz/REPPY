import { expect, test } from '@playwright/test';
import { createInitialState, createWorkoutSession, dateKey } from '../../app/reppy-data';

for (const reversed of [false, true]) {
  test(`started workout, timed appointment and overdue online task, reversed=${reversed}`, async ({ page }) => {
    const data = createInitialState();
    data.loggedIn = true;
    data.role = 'student';
    const source = data.assignments.find(item => item.id === 'assignment-artem-push-today')!;
    data.activeStudentId = source.studentId;
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const overdue = { ...source, id: 'late', scheduledFor: dateKey(yesterday), format: 'online' as const, scheduledTime: undefined };
    const today = { ...source, scheduledFor: dateKey(), scheduledTime: '16:00' };
    const started = { ...overdue, id: 'started' };
    data.assignments = [overdue, today, started];
    if (reversed) data.assignments.reverse();
    data.sessions = [createWorkoutSession(started, { ...source.workoutSnapshot, name: 'Начатая тренировка' }, 'student')];
    await page.addInitScript(state => localStorage.setItem('reppy-demo-v0', JSON.stringify(state)), data);
    await page.goto('/#/student');
    await expect(page.locator('.student-focus-card')).toContainText('Начатая тренировка');
    await expect(page.locator('.student-upcoming-row').first()).toContainText('16:00');
    await expect(page.locator('.student-upcoming-row').last()).toContainText('Онлайн');
  });
}

for (const role of ['trainer', 'student'] as const) {
  test(`full history opens older results and returns to the same screen for ${role}`, async ({ page }) => {
    const data = createInitialState();
    data.loggedIn = true;
    data.role = role;
    data.sessions.reverse();
    const results = data.sessions.filter(item => item.studentId === 'artem' && item.completedAt)
      .sort((a, b) => Date.parse(b.completedAt!) - Date.parse(a.completedAt!) || a.id.localeCompare(b.id));
    await page.addInitScript(state => localStorage.setItem('reppy-demo-v0', JSON.stringify(state)), data);
    const path = role === 'trainer' ? '/trainer/clients/artem' : '/student/calendar';
    await page.goto('/#' + path);
    await page.getByRole('button', { name: 'История тренировок', exact: true }).click();
    const rows = page.locator('.session-row:visible');
    await expect(rows).toHaveCount(results.length);
    await rows.nth(3).click();
    await expect(page).toHaveURL(new RegExp('/sessions/' + results[3].id + '$'));
    await page.getByRole('button', { name: 'Назад', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('#' + path + '$'));
    await expect(rows).toHaveCount(results.length);
  });
}

test('payment preserves local day near midnight and distinguishes zero from an empty amount', async ({ page }) => {
  const data = createInitialState();
  data.loggedIn = true;
  const entry = data.subscriptionEntries.find(item => item.studentId === 'artem' && item.kind === 'payment')!;
  entry.occurredAt = '2026-11-28T22:30:00Z';
  await page.addInitScript(state => {
    if (!localStorage.getItem('reppy-demo-v0')) localStorage.setItem('reppy-demo-v0', JSON.stringify(state));
  }, data);
  const url = '/#/trainer/clients/artem/subscription/payments/' + entry.id;
  await page.goto(url);
  const amount = page.getByLabel('Стоимость, ₽');
  const save = page.getByRole('button', { name: 'Сохранить изменения' });
  await expect(page.getByRole('button', { name: /Дата оплаты: 29 ноября/ })).toBeVisible();
  await amount.fill('');
  await save.click();
  await expect(page.getByText('Укажи корректную стоимость.')).toBeVisible();
  for (const value of ['0', '99,50']) {
    await amount.fill(value);
    await save.click();
    await expect(page).toHaveURL(/\/subscription$/);
    await page.goto(url);
    await expect(amount).toHaveValue(value === '0' ? '0' : '99.5');
    await expect(page.getByRole('button', { name: /Дата оплаты: 29 ноября/ })).toBeVisible();
  }
});

for (const theme of ['light', 'dark']) {
  test(`history uses the trainer library and save status has distinct colors in ${theme}`, async ({ page }) => {
    const data = createInitialState();
    data.loggedIn = true;
    const session = data.sessions.find(item => item.completedAt && item.studentId === 'artem')!;
    const name = 'Аудит гантели';
    data.customExercises.push({ id: 'audit-dumbbells', name, primaryMuscle: 'Спина', muscleGroups: ['Спина'], equipment: 'Гантели', loadMode: 'external', measureType: 'reps' });
    await page.addInitScript(({ data, theme }) => {
      localStorage.setItem('reppy-demo-v0', JSON.stringify(data));
      localStorage.setItem('reppy-ui:theme', theme);
    }, { data, theme });
    await page.goto('/#/trainer/sessions/' + session.id + '/edit');
    const status = page.locator('.active-workout-metadata .save-state');
    await expect(status).toHaveAttribute('role', 'status');
    const colors = await status.evaluate(node => ['saved', 'saving', 'error'].map(state => {
      const clone = node.cloneNode(true) as HTMLElement;
      clone.className = 'save-state ' + state;
      node.parentElement!.append(clone);
      const color = getComputedStyle(clone).color;
      clone.remove();
      return color;
    }));
    expect(new Set(colors).size).toBe(3);
    await page.getByRole('button', { name: 'Добавить упражнение', exact: true }).first().click();
    const picker = page.getByRole('dialog');
    await picker.getByRole('searchbox').fill(name);
    await expect(picker.getByRole('button', { name: 'Создать своё упражнение' })).toBeVisible();
    await picker.getByRole('button', { name: 'Добавить ' + name, exact: true }).click();
    await picker.getByRole('button', { name: 'Готово' }).click();
    await page.getByRole('button', { name: 'Сохранить исправления' }).click();
    await expect(page.locator('.result-exercises')).toContainText(name);
  });
}

for (const theme of ['dark', 'light'] as const) for (const width of [360, 390, 1280]) {
  test(`calendar, progress filters and system appearance ${theme} ${width}`, async ({ page }, info) => {
    const data = createInitialState();
    data.loggedIn = true;
    data.role = 'student';
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(({ data, theme }) => {
      if (!localStorage.getItem('reppy-demo-v0')) {
        localStorage.setItem('reppy-demo-v0', JSON.stringify(data));
        localStorage.setItem('reppy-ui:theme', theme);
      }
    }, { data, theme });
    await page.goto('/#/student/calendar');
    const today = page.locator('.calendar-grid button.today');
    await expect(today.locator('i')).toHaveCount(1);
    const day = page.locator('.calendar-grid button:not(.outside, .today)').first();
    await day.focus();
    await day.press('Enter');
    await expect(day).toHaveAttribute('aria-pressed', 'true');
    await expect(today).toHaveAttribute('aria-pressed', 'false');
    const background = (node: Element) => getComputedStyle(node).backgroundColor;
    expect(await day.evaluate(background)).not.toEqual(await today.evaluate(background));
    await page.getByRole('button', { name: 'Следующий месяц' }).click();
    await page.getByRole('button', { name: 'Сегодня', exact: true }).click();
    await expect(today).toHaveAttribute('aria-pressed', 'true');
    expect(await today.locator('i').evaluate(background)).not.toEqual(await today.evaluate(background));
    await page.screenshot({ animations: 'disabled', path: info.outputPath('calendar.png') });
    await page.goto('/#/student/progress');
    const filters = page.locator('.progress-filters');
    const input = filters.locator('input');
    const select = filters.locator('select');
    await expect(input).toBeVisible();
    const longest = await select.locator('option').evaluateAll(items => items.sort((a, b) => b.textContent!.length - a.textContent!.length)[0].textContent!);
    await select.selectOption({ label: longest });
    // Read both controls in one animation frame while the route is sliding in.
    const [searchBox, groupBox] = await filters.evaluate(element =>
      ['input', 'select'].map(tag => {
        const { y, height } = element.querySelector(tag)!.getBoundingClientRect();
        return { y, height };
      }));
    if (width < 600) expect(groupBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
    else expect(groupBox.y).toBe(searchBox.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('progress.png') });
    await page.goto('/#/student/profile');
    await page.emulateMedia({ colorScheme: theme });
    await page.getByRole('button', { name: 'Системная тема' }).click();
    await page.reload();
    const other = theme === 'light' ? 'dark' : 'light';
    await page.emulateMedia({ colorScheme: other });
    await expect(page.locator('html')).toHaveAttribute('data-theme', other);
    await page.getByRole('button', { name: theme === 'light' ? 'Включить светлую тему' : 'Включить тёмную тему' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  });
}
