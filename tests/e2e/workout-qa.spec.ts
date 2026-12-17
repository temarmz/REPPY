import { expect, test, type Page } from '@playwright/test';
import { createInitialState, type DemoState } from '../../app/reppy-data';
import { profileAction } from './profile-action';
import { buttonContrast } from './button-contrast';

const assignmentId = 'assignment-artem-push-today';
const assignmentRoute = '/#/student/calendar/assignments/' + assignmentId;
const rescheduleKey = 'reppy-ui:draft:reschedule:' + assignmentId;

async function seed(page: Page, role: 'trainer' | 'student', theme = 'dark') {
  const data = createInitialState();
  data.loggedIn = true;
  data.role = role;
  data.activeStudentId = 'artem';
  const assignment = data.assignments.find(item => item.id === assignmentId)!;
  assignment.scheduledFor = '2026-12-13';
  assignment.scheduledTime = '19:30';
  assignment.revision = 8;
  const session = data.sessions.at(-1)!;
  session.startedAt = '2026-12-11T21:15:00Z';
  session.completedAt = '2026-12-11T22:00:00Z';
  const history = data.assignments.find(item => item.id === session.assignmentId)!;
  history.scheduledFor = '2026-12-11';
  history.scheduledTime = '19:00';
  data.sessions = [session];
  await page.clock.setFixedTime(new Date('2026-12-13T10:00:00Z'));
  await page.addInitScript(({ data, theme }) => {
    if (!localStorage.getItem('reppy-demo-v0')) localStorage.setItem('reppy-demo-v0', JSON.stringify(data));
    localStorage.setItem('reppy-ui:theme', theme);
  }, { data, theme });
  return session;
}

async function failNextSave(page: Page) {
  await page.evaluate(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'reppy-demo-v0') {
        Storage.prototype.setItem = save;
        throw new DOMException('Проверь соединение и попробуй снова.', 'NetworkError');
      }
      save.call(this, key, value);
    };
  });
}

const state = (page: Page) => page.evaluate((): DemoState => JSON.parse(localStorage.getItem('reppy-demo-v0')!));

for (const theme of ['light', 'dark']) {
  test(`форма завершения без потери данных закрывается кнопкой в теме ${theme}`, async ({ page }, info) => {
    await seed(page, 'trainer', theme);
    await page.goto('/#/trainer/workout/' + assignmentId);
    const finish = page.getByRole('button', { name: 'Завершить тренировку' });
    await finish.click();
    const dialog = page.getByRole('dialog', { name: 'Завершение тренировки' });
    const close = dialog.getByRole('button', { name: 'Закрыть', exact: true });
    await expect(close).toBeInViewport();
    expect(await buttonContrast(close)).toBeGreaterThanOrEqual(3);
    const icon = close.locator('.ui-icon');
    await expect(icon).toHaveCSS('mask-image', /icon-close-reppy.svg/);
    await expect(icon).toHaveCSS('background-color', await close.evaluate(node => getComputedStyle(node).color));
    await icon.evaluate(async node => {
      const image = new Image();
      image.src = getComputedStyle(node).maskImage.slice(5, -2);
      await image.decode();
    });
    await page.screenshot({ animations: 'disabled', path: info.outputPath('finish-' + theme + '.png') });
    await close.click();
    await expect(dialog).toHaveCount(0);
    await expect(finish).toBeEnabled();
    expect((await state(page)).sessions.filter(s => s.assignmentId === assignmentId && !s.completedAt)).toHaveLength(1);
  });

  test(`лендинг без обрезанных заголовков и кнопок, ${theme}`, async ({ page }, info) => {
    await page.addInitScript(theme => localStorage.setItem('reppy-ui:theme', theme), theme);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Попробовать REPPY' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [320, 360, 390, 540, 760, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: width <= 390 ? 844 : 960 });
      await expect(page.locator('.welcome-copy .primary-button')).toHaveCSS('min-height', '60px');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await page.locator('.welcome-page :is(h1,h2,h3,button)').evaluateAll(controls =>
        controls.filter(control => control.scrollWidth > control.clientWidth + 1).map(control => control.textContent))).toEqual([]);
      if (width === 320 || width === 1440) {
        await page.screenshot({ animations: 'disabled', path: info.outputPath(`landing-${width}-${theme}.png`) });
      }
    }
  });
}

test('завершение после ошибки не показывает успех до повтора и не дублирует списание', async ({ page }, info) => {
  await seed(page, 'student');
  await page.goto('/#/student/workout/' + assignmentId);
  await expect(page.locator('.save-state')).toHaveText('Сохранено');
  await page.getByRole('button', { name: 'Завершить тренировку' }).click();
  await failNextSave(page);
  await page.getByRole('button', { name: 'Подтвердить завершение' }).click();
  const active = page.getByRole('main');
  await expect(active.getByText('Сохранение не подтверждено')).toBeVisible();
  await expect(active.getByText('Результат сохранён')).toHaveCount(0);
  await expect(active.locator('.success-illustration')).toHaveCount(0);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('finish-error.png') });
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(active.getByText('Результат сохранён')).toBeVisible();
  await page.reload();
  const after = await state(page);
  const completed = after.sessions.filter(item => item.assignmentId === assignmentId && item.completedAt);
  expect(completed).toHaveLength(1);
  expect(after.subscriptionEntries.filter(entry => entry.sessionId === completed[0].id && entry.kind === 'session-charge')).toHaveLength(1);
});

for (const [width, theme] of [[360, 'light'], [390, 'dark'], [1280, 'light']] as const) {
  test(`перенос, отмена, ошибка, повтор и решение тренера, ${width} ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await seed(page, 'student', theme);
    await page.goto(assignmentRoute);
    const open = page.getByRole('button', { name: 'Предложить другое время' });
    const time = page.getByLabel('Новое время');
    const date = page.getByRole('button', { name: /^Новая дата:/ });
    const send = page.getByRole('button', { name: 'Отправить тренеру' });
    const request = page.getByText('Новое время предложено');
    const draft = () => page.evaluate(key => localStorage.getItem(key), rescheduleKey);
    const saved = async () => (await state(page)).assignments.find(item => item.id === assignmentId)!;
    const before = await saved();
    await open.click();
    await expect(send).toBeDisabled();
    await time.fill('12:59');
    await expect(send).toBeDisabled();
    await time.fill('17:15');
    await expect(send).toBeEnabled();
    await page.getByRole('button', { name: 'Отмена', exact: true }).click();
    await expect(open).toBeVisible();
    expect(await draft()).toBeNull();
    expect(await saved()).toEqual(before);
    await open.click();
    await expect(time).toHaveValue('19:30');
    await date.press('Enter');
    const calendar = page.getByRole('dialog', { name: 'Новая дата' });
    await expect(calendar.getByRole('button', { name: /^12 декабря/ })).toBeDisabled();
    await calendar.getByRole('button', { name: /^15 декабря/ }).click();
    await calendar.getByRole('button', { name: 'Выбрать дату' }).click();
    await expect(date).toBeFocused();
    await time.fill('17:15');
    await page.reload();
    await expect(time).toHaveValue('17:15');
    await expect(date).toContainText('15 декабря');
    await page.screenshot({ animations: 'disabled', path: info.outputPath('reschedule.png') });
    await failNextSave(page);
    await send.click();
    await expect(page.getByText('Не удалось сохранить изменения')).toBeVisible();
    await expect(request).toHaveCount(0);
    await expect(time).toHaveValue('17:15');
    await expect(send).toBeDisabled();
    expect(await saved()).toEqual(before);
    expect(await draft()).toContain('17:15');
    await page.screenshot({ animations: 'disabled', path: info.outputPath('error.png') });
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    await expect(request).toBeVisible();
    await expect.poll(draft).toBeNull();
    expect(await saved()).toMatchObject({ scheduledTime: '19:30', scheduledFor: '2026-12-13',
      rescheduleRequest: { scheduledTime: '17:15', scheduledFor: '2026-12-15' } });
    await page.reload();
    await expect(request).toBeVisible();
    await expect(page.locator('.student-request-status')).toContainText('15 декабря · 17:15');
    await page.screenshot({ animations: 'disabled', path: info.outputPath('proposed.png') });
    await page.getByRole('button', { name: 'Назад' }).click();
    await expect(page).toHaveURL(/#\/student\/calendar$/);
    await profileAction(page, 'Переключиться в роль тренера');
    await expect(page.locator('.reschedule-notification-row')).toContainText('15 декабря · 17:15');
    await page.locator('.reschedule-notification-row').click();
    await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
    await expect.poll(saved).toMatchObject({ scheduledFor: '2026-12-15', scheduledTime: '17:15' });
    await profileAction(page, 'Переключиться в роль ученика');
    await page.goto(assignmentRoute);
    await page.reload();
    await expect(open).toBeVisible();
    await expect(request).toHaveCount(0);
    await expect(page.locator('.student-assignment-meta')).toContainText('17:15');
    await open.click();
    await expect(time).toHaveValue('17:15');
    await expect(send).toBeDisabled();
  });

  test(`исправленный подход остаётся в истории и на графике, ${width} ${theme}`, async ({ page, context }, info) => {
    await page.setViewportSize({ width, height: 844 });
    const session = await seed(page, 'trainer', theme);
    const url = '/#/trainer/sessions/' + session.id;
    await page.goto(url + '/edit');
    const first = session.workoutSnapshot.exercises[0];
    const reps = page.getByRole('textbox', { name: 'Повторы, подход 1, упражнение 1 — ' + first.name, exact: true });
    const weight = page.getByRole('textbox', { name: 'Вес в кг, подход 1, упражнение 1 — ' + first.name, exact: true });
    await reps.fill('17');
    await reps.press('Tab');
    await expect(weight).toBeFocused();
    await weight.fill('102,5');
    await weight.press('Enter');
    await expect(weight).not.toBeFocused();
    await expect(weight).toHaveCSS('height', width < 801 ? '44px' : '48px');
    const status = page.locator('.save-state');
    await expect(status).toHaveText('Черновик');
    await expect(status).not.toHaveClass(/saved/);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('correction.png') });
    await context.setOffline(true);
    await expect(status).toHaveText('Нет сети');
    await context.setOffline(false);
    await expect(status).toHaveText('Черновик');
    await page.getByRole('button', { name: 'Сохранить исправления' }).click();
    await expect(page.locator('.session-summary')).toContainText('45:00');
    await page.reload();
    const result = page.locator('.result-exercises article').first();
    await expect(result).toContainText('17 повторов · 102,5 кг');
    await expect(page.locator('.session-timing time')).toHaveText(['Начало по плану · 11 декабря · 19:00', 'Фактическое начало · 12 декабря · 00:15']);
    const after = await state(page);
    expect(after.sessions).toHaveLength(1);
    expect(after.sessions[0].completedAt).toBe(session.completedAt);
    expect(after.sessions[0].results[0]).toMatchObject({ actualReps: 17, actualWeight: 102.5, completed: true });
    await page.screenshot({ animations: 'disabled', path: info.outputPath('result.png') });
    await result.getByRole('button', { name: 'Прогресс упражнения' }).click();
    await expect(page.locator('.progress-set').first()).toContainText('17 повторов');
    await expect(page.getByRole('button', { name: /17 повторов$/ })).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ animations: 'disabled', path: info.outputPath('chart.png') });
    await page.getByRole('button', { name: 'Открыть тренировку' }).click();
    await expect(page).toHaveURL(new RegExp('/sessions/' + session.id + '$'));
    await expect(result).toContainText('17 повторов · 102,5 кг');
  });
}

test('перенос нельзя отправить с новой ревизией даже при тех же дате и времени', async ({ page }, info) => {
  await seed(page, 'student');
  await page.goto(assignmentRoute);
  const open = page.getByRole('button', { name: 'Предложить другое время' });
  await open.click();
  await page.getByLabel('Новое время').fill('20:05');
  await page.evaluate(id => {
    const data: DemoState = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
    data.assignments.find(item => item.id === id)!.revision = 9;
    localStorage.setItem('reppy-demo-v0', JSON.stringify(data));
  }, assignmentId);
  await page.reload();
  await expect(page.getByText(/Назначение изменилось/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Отправить тренеру' })).toBeDisabled();
  await page.screenshot({ animations: 'disabled', path: info.outputPath('stale.png') });
  await page.getByRole('button', { name: 'Отмена' }).click();
  await open.click();
  await expect(page.getByLabel('Новое время')).toHaveValue('19:30');
});

test('у онлайн-занятия нет планового времени, фактическое начало в местной зоне', async ({ page }, info) => {
  const session = await seed(page, 'student', 'light');
  await page.goto('/#/student');
  await page.evaluate(id => {
    const data: DemoState = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
    data.assignments.find(item => item.id === id)!.format = 'online';
    localStorage.setItem('reppy-demo-v0', JSON.stringify(data));
  }, session.assignmentId);
  await page.goto('/#/student/calendar/sessions/' + session.id);
  await page.reload();
  await expect(page.locator('.session-timing time')).toHaveText(['По плану · 11 декабря · Онлайн', 'Фактическое начало · 12 декабря · 00:15']);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('online.png') });
});
