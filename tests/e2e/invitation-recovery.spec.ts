import { expect, test, type Page } from '@playwright/test';
import { buildAuthPage } from './auth-page';

const root = 'https://reppyapp.ru/';
const token = 'qa_7'.repeat(12);
const url = root + '#/invite/' + token;
const email = 'alexander.long-address@example.com';
const key = 'reppy:pending-student-invitation';
let html: string;

test.use({ serviceWorkers: 'block' });
test.beforeAll(async () => { html = await buildAuthPage(); });

async function setup(page: Page) {
  const calls: string[] = [];
  let accepted = false;
  await page.context().routeWebSocket('**/*', () => {});
  await page.context().route('**/*', route => route.abort());
  await page.context().route(url => url.origin + url.pathname === root, route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.context().route(root + 'logo-wordmark.png', route => route.fulfill({ path: 'public/logo-wordmark.png' }));
  await page.context().route(/^https:\/\/reppyapp\.ru\/icons\/icon-[a-z-]+\.svg$/, route =>
    route.fulfill({ path: 'public' + new URL(route.request().url()).pathname }));
  await page.context().route('https://qa.invalid/**', async route => {
    const path = new URL(route.request().url()).pathname.split('/').pop()!;
    const body = route.request().postDataJSON();
    calls.push(path);
    if (path === 'get_student_invitation_preview') {
      expect(body.p_token).toBe(token);
      return route.fulfill({ json: { studentName: 'Александр', trainerName: 'Александра Севастьянова', expiresAt: new Date(Date.now() + 3600000).toISOString() } });
    }
    if (path === 'otp') return route.fulfill({ json: {} });
    if (path === 'verify') return route.fulfill({ json: {
      access_token: 'header.payload.signature', refresh_token: 'refresh', expires_in: 3600, token_type: 'bearer',
      user: { id: body.email === email ? 'account' : 'other', email: body.email, email_confirmed_at: '2026-12-01T10:00:00Z' },
    } });
    if (path === 'accept_student_invitation') {
      expect(body.p_token).toBe(token);
      accepted = true;
      return route.fulfill({ json: { id: 'relation', status: 'active' } });
    }
    if (accepted && path === 'profiles') return route.fulfill({ json: [{ id: 'account', role: 'student', display_name: 'Александр' }] });
    if (accepted && path === 'trainer_student_relationships') return route.fulfill({ json: [{ id: 'relation', student_id: 'student', trainer_id: 'trainer', status: 'active' }] });
    if (accepted && path === 'students') return route.fulfill({ json: [{ id: 'student', account_id: 'account', name: 'Александр' }] });
    return route.fulfill({ json: [] });
  });
  return calls;
}

async function requestCode(page: Page, address = email) {
  await page.getByLabel('Электронная почта').fill(address);
  await page.getByRole('button', { name: 'Получить код' }).press('Enter');
  await expect(page.getByLabel('Введи 6 цифр')).toBeVisible();
}

test('copy the complete invitation from Telegram and open it in a separate browser', async ({ page, browser }, info) => {
  const calls = await setup(page);
  const mobile = info.project.use.isMobile;
  if (mobile) await page.setViewportSize({ width: 360, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem('reppy-ui:theme', 'light');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (value: string) => { document.body.dataset.link = value; },
    } });
  });
  await page.goto(root + '?from=telegram#/invite/' + token);
  const copy = page.getByRole('button', { name: 'Скопировать приглашение' });
  if (!mobile) {
    await expect(page.getByLabel('Имя и фамилия')).toHaveValue('Александр');
    await expect(copy).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('desktop.png'), fullPage: true, scale: 'css' });
    await requestCode(page);
    await expect(copy).toHaveCount(0);
    return;
  }
  await expect(copy).toBeVisible();
  await page.screenshot({ path: info.outputPath('entry.png'), fullPage: true, scale: 'css' });
  await requestCode(page);
  expect(new URL(page.url()).hash).toBe('#/invite/' + token);
  await copy.click();
  const link = await page.locator('body').getAttribute('data-link');
  expect(link).toBe(url);
  expect(calls).not.toContain('accept_student_invitation');
  const safari = await browser.newPage({ serviceWorkers: 'block' });
  try {
    await setup(safari);
    await safari.goto(link!);
    await expect(safari.getByLabel('Имя и фамилия')).toHaveValue('Александр');
    await expect(safari.getByLabel('Электронная почта')).toHaveValue('');
    await safari.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    await safari.getByRole('button', { name: 'Скопировать приглашение' }).click();
    await expect(safari.getByLabel('Скопируй ссылку вручную')).toHaveValue(url);
    expect(await safari.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await safari.screenshot({ path: info.outputPath('manual.png'), fullPage: true, scale: 'css' });
  } finally { await safari.close(); }
});

test('restore only the matching unfinished registration and require explicit acceptance', async ({ page }, info) => {
  const calls = await setup(page);
  await page.goto(url);
  await requestCode(page);
  await page.screenshot({ path: info.outputPath('code.png'), fullPage: true, scale: 'css' });
  await page.route('**/auth/v1/verify', route => route.abort('connectionfailed'), { times: 1 });
  await page.getByLabel('Введи 6 цифр').fill('654321');
  await expect(page.getByRole('alert')).toContainText('Если код уже использован, запроси новый.');
  await expect(page.getByLabel('Введи 6 цифр')).toHaveValue('654321');
  const draft = await page.evaluate(key => localStorage.getItem(key), key);
  expect(draft).toBeTruthy();
  expect(draft).not.toContain(email);
  expect(draft).not.toContain('654321');
  expect(calls.filter(action => action === 'otp')).toHaveLength(1);
  expect(calls).not.toContain('verify');
  await page.goto(root + '#/auth/sign-in');
  await requestCode(page);
  await page.getByLabel('Введи 6 цифр').fill('012345');
  const accept = page.getByRole('button', { name: 'Принять приглашение', exact: true });
  await expect(accept).toBeVisible();
  await expect(page).toHaveURL(url);
  await page.goto(root);
  await page.reload();
  await expect(accept).toBeVisible();
  await expect(page).toHaveURL(url);
  await expect(page.getByRole('button', { name: 'Скопировать приглашение' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('restored.png'), fullPage: true, scale: 'css' });
  expect(calls).not.toContain('accept_student_invitation');
  expect(calls).not.toContain('register_email_trainer');
  await accept.click();
  await expect(page).toHaveURL(root + '#/student');
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
  expect(calls.filter(action => action === 'accept_student_invitation')).toHaveLength(1);
});

for (const reason of ['different email', 'expired', 'closed']) {
  test('skip recovery for ' + reason, async ({ page }, info) => {
    const calls = await setup(page);
    await page.goto(url);
    await requestCode(page);
    if (reason === 'closed') {
      await page.getByRole('button', { name: 'Изменить почту' }).click();
      await page.getByRole('button', { name: 'Закрыть приглашение' }).click();
    } else {
      if (reason === 'expired') await page.evaluate(key => {
        const value = JSON.parse(localStorage.getItem(key)!);
        localStorage.setItem(key, JSON.stringify({ ...value, expiresAt: Date.now() - 1 }));
      }, key);
      await page.goto(root + '#/auth/sign-in');
    }
    calls.length = 0;
    await requestCode(page, reason === 'different email' ? 'other@example.com' : email);
    await page.getByLabel('Введи 6 цифр').fill('012345');
    const paste = page.getByRole('button', { name: 'Вставить приглашение' });
    await expect(paste).toBeVisible();
    expect(calls).not.toContain('get_student_invitation_preview');
    expect(calls).not.toContain('accept_student_invitation');
    if (reason !== 'different email') expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
    if (reason === 'closed') {
      await page.screenshot({ path: info.outputPath('missing.png'), fullPage: true, scale: 'css' });
      await paste.click();
      await page.getByLabel('Вставь ссылку от тренера').fill(url);
      await page.getByRole('button', { name: 'Открыть приглашение' }).click();
      await expect(page.getByRole('button', { name: 'Принять приглашение' })).toBeVisible();
    }
  });
}

test('retain transfer after a preview outage and discard revoked registration', async ({ page }, info) => {
  const calls = await setup(page);
  await page.route('**/rpc/get_student_invitation_preview', route => route.abort('connectionfailed'), { times: 1 });
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'Не удалось проверить приглашение' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Скопировать приглашение' })).toHaveCount(info.project.use.isMobile ? 1 : 0);
  await page.screenshot({ path: info.outputPath('preview-network.png'), fullPage: true, scale: 'css' });
  await page.getByRole('button', { name: 'Проверить ещё раз' }).click();
  await requestCode(page);
  await page.route('**/rpc/get_student_invitation_preview', route => route.fulfill({
    status: 400, json: { code: 'P0002', message: 'Invitation is not available: revoked' },
  }));
  await page.getByLabel('Введи 6 цифр').fill('012345');
  await expect(page.getByText('Тренер отозвал это приглашение.', { exact: false })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
  await page.getByRole('button', { name: 'На главную' }).click();
  await expect(page.getByRole('button', { name: 'Вставить приглашение' })).toBeVisible();
  expect(calls).not.toContain('accept_student_invitation');
});
