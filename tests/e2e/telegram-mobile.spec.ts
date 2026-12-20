import { createHash } from 'node:crypto';
import { devices, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'vite';

const app = 'http://localhost:5173/';
const domain = 'https://reppyapp.ru/';
const legacy = 'https://temarmz-reppy-fd37.twc1.net/';
const oauth = 'https://oauth.telegram.org/auth';
const invitation = 'i'.repeat(48);
const expiresAt = new Date(Date.now() + 48 * 60 * 60_000).toISOString();
const names = { trainer: 'Анна Волкова', student: 'Мария Иванова' };
const files = new Map<string, string | Buffer>();

test.use({ serviceWorkers: 'block' });
test.beforeAll(async () => {
  const result = await build({
    configFile: 'vite.pages.config.ts', envFile: false, logLevel: 'silent',
    define: { 'import.meta.env.VITE_SUPABASE_URL': '"https://qa.invalid"', 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '"fake"' },
    build: { write: false },
  });
  for (const output of Array.isArray(result) ? result : [result]) {
    if (!('output' in output)) continue;
    for (const file of output.output) files.set('/' + file.fileName, file.type === 'chunk' ? file.code : Buffer.from(file.source));
  }
});

async function serveApp(context: BrowserContext) {
  // Use the real domains without contacting the site, Telegram or Supabase.
  await context.routeWebSocket('**/*', () => {});
  await context.route('**/*', route => route.abort());
  await context.route(url => [app, domain, legacy].includes(url.origin + '/'), route => {
    const { pathname } = new URL(route.request().url());
    const path = pathname === '/' ? '/index.html' : pathname;
    const body = files.get(path);
    if (body) return route.fulfill({ body, contentType: path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html' });
    return route.fulfill({ path: 'public' + path });
  });
  await context.route(oauth + '?*', route => route.fulfill({ contentType: 'text/html', body: 'Telegram' }));
}

test.beforeEach(async ({ context }) => serveApp(context));

async function mockAccount(context: BrowserContext, role: keyof typeof names) {
  const calls: Record<string, string>[] = [];
  const user = { id: role + '-account' };
  await context.route('https://qa.invalid/**', route => {
    const { pathname } = new URL(route.request().url());
    const body = route.request().postDataJSON();
    if (pathname === '/functions/v1/telegram-auth') {
      calls.push(body);
      if (body.action === 'config') return route.fulfill({ json: { redirectFlowConfigured: true } });
      if (body.action === 'exchange-code') return route.fulfill({ json: { idToken: 'telegram-id' } });
      return route.fulfill({ json: { status: 'authenticated', tokenHash: 'qa-hash' } });
    }
    if (pathname === '/auth/v1/verify') {
      calls.push({ action: 'verify', ...body });
      return route.fulfill({ json: { access_token: 'header.payload.signature', refresh_token: 'refresh', expires_in: 3600, token_type: 'bearer', user } });
    }
    if (pathname.endsWith('/get_student_invitation_preview')) {
      expect(body.p_token).toBe(invitation);
      return route.fulfill({ json: { studentName: names.student, trainerName: names.trainer, expiresAt } });
    }
    if (pathname.endsWith('/accept_student_invitation')) expect(body.p_token).toBe(invitation);
    if (pathname.startsWith('/auth/') || pathname.includes('/rpc/register_') || pathname.endsWith('/accept_student_invitation')) calls.push({ action: pathname });
    if (pathname.endsWith('/get_telegram_connection')) return route.fulfill({ json: [{ connected: true, username: 'qa_' + role }] });
    if (pathname.endsWith('/profiles')) return route.fulfill({ json: [{ id: user.id, role, display_name: names[role] }] });
    if (pathname.endsWith('/trainer_student_relationships')) return route.fulfill({ json: [{ id: 'relation', student_id: 'child', trainer_id: 'trainer-account', status: 'active' }] });
    if (pathname.endsWith('/students')) return route.fulfill({ json: [{ id: 'child', account_id: 'student-account', name: names.student }] });
    return route.fulfill({ json: [] });
  });
  return calls;
}

async function start(page: Page, invite = false) {
  await page.goto(app + (invite ? '#/invite/' + invitation : '#/auth/sign-in'));
  await page.getByRole('button', { name: 'Telegram и другие способы' }).click();
  await page.getByRole('button', { name: invite ? 'Принять через Telegram' : 'Продолжить через Telegram' }).click();
  await expect(page).toHaveURL(url => url.origin + url.pathname === oauth);
  const params = new URL(page.url()).searchParams;
  expect(params.get('response_type')).toBe('code');
  expect(params.get('redirect_uri')).toBe(domain);
  expect(params.get('code_challenge_method')).toBe('S256');
  expect(params.get('nonce')).toMatch(/^[a-f0-9]{64}$/);
  expect(params.get('state')).toMatch(/^[\w-]{40,}$/);
  return params;
}

async function checkProfile(target: Page, role: keyof typeof names, site = app) {
  await expect(target).toHaveURL(site + '#/' + role);
  await target.getByRole('button', { name: 'Профиль', exact: true }).click();
  const profile = target.getByLabel('Данные аккаунта');
  await expect(profile).toContainText(names[role]);
  await target.reload();
  await expect(profile).toContainText(names[role]);
  await expect(target.getByText('@qa_' + role, { exact: true })).toBeVisible();
  await expect(target).toHaveURL(site + '#/' + role + '/profile');
  await target.screenshot({ path: test.info().outputPath('profile.png'), animations: 'disabled' });
}

async function signIn(page: Page, role: keyof typeof names, standalone = false) {
  const context = page.context();
  const invite = standalone && role === 'student';
  if (role === 'trainer') await context.addInitScript(origin => {
    if (location.origin === origin) localStorage.setItem('reppy-ui:theme', 'light');
  }, new URL(app).origin);
  const calls = await mockAccount(context, role);
  const params = await start(page, invite);
  // A new top-level page has the same localStorage but no sessionStorage from the old page.
  const target = standalone ? await context.newPage() : page;
  if (standalone) await page.close();
  if (invite) await target.setViewportSize({ width: 360, height: 800 });
  // Replay the callback in the local test tab where this attempt was stored.
  await target.goto(app + '?code=single-use&state=' + params.get('state'));
  await checkProfile(target, role);
  expect(await target.evaluate(() => [localStorage, sessionStorage].map(storage => storage.getItem('reppy-telegram-oidc')))).toEqual([null, null]);

  const nonce = params.get('nonce');
  expect(calls).toMatchObject([
    { action: 'config' },
    { action: 'exchange-code', code: 'single-use', nonce, redirectUri: domain, verifier: expect.stringMatching(/^[\w-]{43,128}$/) },
    { action: invite ? 'accept-student-invitation' : 'login', ...(invite && { invitationToken: invitation }), idToken: 'telegram-id', nonce },
    { action: 'verify', type: 'magiclink', token_hash: 'qa-hash' },
  ]);
  expect(createHash('sha256').update(calls[1].verifier).digest('base64url')).toBe(params.get('code_challenge'));
}

for (const role of ['trainer', 'student'] as const) {
  test(`Telegram redirect and reload as ${role}`, async ({ page }) => signIn(page, role));
}

async function botCode(page: Page, standalone = false, site = app) {
  const context = page.context();
  const role = standalone ? 'student' : 'trainer';
  const calls = await mockAccount(context, role);
  const verifier = () => page.evaluate(pwa => JSON.parse((pwa ? localStorage : sessionStorage).getItem('reppy-telegram-code') ?? 'null')?.verifier, standalone);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const capture = (name: string) => page.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled', scale: 'css' });
  const begin = button('Войти по коду из Telegram');
  const open = button('Открыть @reppyappbot');
  const field = page.getByLabel('Код от @reppyappbot');
  const submit = button('Войти');
  await page.goto(site + '#/auth/sign-in');
  if (site === app) await page.getByRole('button', { name: 'Telegram и другие способы' }).click();
  else {
    await expect(button('Telegram и другие способы')).toHaveCount(0);
    await expect(button('Продолжить через Telegram')).toHaveCount(0);
  }
  const apple = standalone || test.info().project.name === 'iphone-webkit';
  await expect(begin).toHaveClass(apple && site === app ? /primary-button/ : /wide-secondary/);
  await capture('methods');
  await begin.click();
  await expect(open).toBeEnabled();
  await expect(field).toHaveAttribute('autocomplete', 'one-time-code');
  await expect(field).toHaveAttribute('inputmode', 'numeric');
  await capture('bot');
  await field.fill('12-34');
  await button('Отменить').click();
  expect(await verifier()).toBeUndefined();
  if (site === domain) await expect(page.getByLabel('Электронная почта')).toBeVisible();
  await begin.click();
  await expect(field).toHaveValue('');
  const previous = await verifier();
  await field.fill('123');
  await button('Запросить новый код').click();
  await expect(page.getByText('Снова открой бота', { exact: false })).toBeVisible();
  await expect(open).toBeEnabled();
  await expect(field).toHaveValue('');
  const current = await verifier();
  expect(current).toMatch(/^[\w-]{43}$/);
  expect(current).not.toBe(previous);
  if (!apple) {
    await context.route('https://t.me/**', route => route.fulfill({ contentType: 'text/html', body: 'Telegram' }));
    const newTab = context.waitForEvent('page');
    await open.click();
    const bot = await newTab;
    await expect(bot).toHaveURL('https://t.me/reppyappbot?start=login_' + createHash('sha256').update(current).digest('base64url'));
    expect(await bot.evaluate(() => window.opener === null)).toBe(true);
    await bot.close();
  }
  if (standalone) {
    // Reopening the Home Screen icon may load the manifest's start URL without a hash.
    await page.goto('about:blank');
    await page.goto(site);
  } else await page.reload();
  await expect(field).toBeEnabled();
  expect(await verifier()).toBe(current);
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  await page.route('https://qa.invalid/functions/v1/telegram-login-code', async route => {
    const body = route.request().postDataJSON();
    expect(body.verifier).toBe(current);
    calls.push({ action: 'bot-code' });
    if (body.code !== '01234567') return route.fulfill({ status: 400, json: { error: 'invalid' } });
    await ready;
    return route.fulfill({ json: { tokenHash: 'qa-hash' } });
  });
  await field.fill('123 4567');
  await expect(submit).toBeDisabled();
  await field.fill('11111111');
  await field.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Код не подошёл');
  await expect(field).toHaveAccessibleDescription(/Код не подошёл/);
  await capture('invalid');
  await field.fill('0123 4567');
  await expect(submit).toBeEnabled();
  expect(calls).toHaveLength(1);
  await submit.click();
  try {
    await expect(button('Входим…')).toBeDisabled();
    await expect(button('Отменить')).toBeDisabled();
  } finally { release(); }
  await checkProfile(page, role, site);
  expect(await verifier()).toBeUndefined();
  expect(calls).toMatchObject([{ action: 'bot-code' }, { action: 'bot-code' }, { action: 'verify', type: 'magiclink', token_hash: 'qa-hash' }]);
}

test('Telegram bot code, cancellation, renewal and login', async ({ page }) => botCode(page));
test('reppyapp.ru restores an existing trainer through Telegram bot code', async ({ page }) => botCode(page, false, domain));

async function signedInTrainer(page: Page) {
  const calls = await mockAccount(page.context(), 'trainer');
  await page.addInitScript(session => {
    if (location.origin === 'https://reppyapp.ru') localStorage.setItem('sb-qa-auth-token', JSON.stringify(session));
  }, {
    access_token: 'header.payload.signature', refresh_token: 'refresh', expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer',
    user: { id: 'trainer-account', email: 'trainer@example.com', email_confirmed_at: '2026-12-01T10:00:00Z' },
  });
  return calls;
}

test('reppyapp.ru connects Telegram from an email profile without OAuth', async ({ page }) => {
  const calls = await signedInTrainer(page);
  await page.route('**/rpc/get_telegram_connection', route => route.fulfill({ json: [{ connected: false }] }));
  await page.route('**/rpc/create_telegram_link_code', route => route.fulfill({ json: [{ code: 'qa-link' }] }));
  await page.route('https://t.me/**', route => route.fulfill({ contentType: 'text/html', body: 'Telegram' }));
  await page.goto(domain + '#/trainer/profile');
  await page.getByRole('button', { name: 'Подключить Telegram' }).click();
  await expect(page).toHaveURL('https://t.me/reppyappbot?start=qa-link');
  expect(calls).toEqual([]);
});

test('an old invitation goes straight to reppyapp.ru with its query and token intact', async ({ page, context }) => {
  await mockAccount(context, 'student');
  const previewOrigins: string[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/get_student_invitation_preview')) previewOrigins.push(request.headers().origin);
  });
  const suffix = '?from=telegram&next=https%3A%2F%2Fexample.org%2F#/invite/' + invitation;
  await page.goto(legacy + suffix, { waitUntil: 'commit' });
  await expect(page).toHaveURL(domain + suffix);
  await expect(page.getByRole('heading', { name: names.trainer })).toBeVisible();
  expect(previewOrigins).toEqual([new URL(domain).origin]);
});

for (const share of [true, false]) {
  test(`invitation actions clear the bottom navigation, native share: ${share}`, async ({ page }) => {
    await page.setViewportSize(share ? { width: 360, height: 640 } : { width: 390, height: 664 });
    await signedInTrainer(page);
    await page.route('**/rpc/create_student_with_invitation', route =>
      route.fulfill({ json: { token: invitation, studentId: 'invited', relationshipId: 'new-relation', expiresAt } }));
    await page.goto(domain + '#/trainer/clients/invite');
    await page.evaluate(enabled => {
      Object.defineProperty(navigator, 'share', { value: enabled ? async () => {} : undefined });
      Object.defineProperty(navigator, 'clipboard', { value: undefined });
    }, share);
    await page.getByLabel('Имя ученика').fill('Александра Петрова-Севастьянова');
    await page.getByRole('button', { name: 'Создать ссылку' }).click();
    const actions = page.locator('.invite-actions button');
    await expect(actions).toHaveCount(share ? 2 : 1);
    await expect(page.getByRole('button', { name: 'Поделиться' })).toHaveCount(share ? 1 : 0);
    // A Playwright click would automatically scroll and hide the original defect.
    await expect.poll(() => actions.evaluateAll(buttons => buttons.every(button => {
      const { left, width, top, bottom } = button.getBoundingClientRect();
      return [top + 6, bottom - 6].every(y => button.contains(document.elementFromPoint(left + width / 2, y)));
    }))).toBe(true);
    await page.getByRole('button', { name: 'Скопировать ссылку' }).click();
    await expect(page.getByRole('alert')).toContainText('Не удалось скопировать');
    await expect.poll(() => page.locator('.invite-link').evaluate(block => {
      const { left, width, top, bottom } = block.getBoundingClientRect();
      return [top + 6, bottom - 6].every(y => block.contains(document.elementFromPoint(left + width / 2, y)));
    })).toBe(true);
  });
}

test('trainer shares a canonical invitation, student signs in by Telegram code and accepts it', async ({ browser, page, context }) => {
  // A separate browser context keeps the student's credentials independent of the trainer.
  const trainer = await browser.newContext({ serviceWorkers: 'block' });
  let inviteUrl: string;
  try {
    await serveApp(trainer);
    const coach = await trainer.newPage();
    await signedInTrainer(coach);
    await coach.route('**/rpc/create_student_with_invitation', route => {
      expect(route.request().postDataJSON().p_name).toBe(names.student);
      return route.fulfill({ json: { token: invitation, studentId: 'invited', relationshipId: 'new-relation', expiresAt } });
    });
    await coach.goto(domain + '#/trainer/clients/invite');
    await coach.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (url: string) => sessionStorage.setItem('test-copy', url) } });
      Object.defineProperty(navigator, 'share', { value: async ({ url }: ShareData) => sessionStorage.setItem('test-share', url ?? '') });
    });
    await coach.getByLabel('Имя ученика').fill(names.student);
    await coach.getByRole('button', { name: 'Создать ссылку' }).click();
    await expect(coach.locator('output')).toHaveText(domain + '#/invite/' + invitation);
    await coach.screenshot({ path: test.info().outputPath('share.png'), scale: 'css' });
    await coach.getByRole('button', { name: 'Скопировать ссылку' }).click();
    await coach.getByRole('button', { name: 'Поделиться' }).click();
    inviteUrl = await coach.evaluate(() => sessionStorage.getItem('test-share') ?? '');
    expect(inviteUrl).toBe(domain + '#/invite/' + invitation);
    expect(await coach.evaluate(() => sessionStorage.getItem('test-copy'))).toBe(inviteUrl);
  } finally { await trainer.close(); }

  const calls = await mockAccount(context, 'student');
  await page.route('https://qa.invalid/functions/v1/telegram-login-code', route => {
    expect(route.request().postDataJSON()).toMatchObject({ verifier: expect.stringMatching(/^[\w-]{43}$/), code: '01234567' });
    return route.fulfill({ json: { tokenHash: 'qa-hash' } });
  });
  const begin = page.getByRole('button', { name: 'Войти по коду из Telegram' });
  await page.goto(inviteUrl);
  await expect(page.getByRole('heading', { name: names.trainer })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Принять через Telegram' })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('invite.png') });
  await begin.click();
  await page.getByRole('button', { name: 'Отменить' }).click();
  await expect(page).toHaveURL(inviteUrl);
  await begin.click();
  await expect(page.getByRole('button', { name: 'Открыть @reppyappbot' })).toBeEnabled();
  await page.reload();
  await page.getByLabel('Код от @reppyappbot').fill('01234567');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  const accept = page.getByRole('button', { name: 'Принять приглашение', exact: true });
  await expect(accept).toBeEnabled();
  await expect(page).toHaveURL(inviteUrl);
  expect(calls.map(call => call.action)).toEqual(['verify']);
  await page.screenshot({ path: test.info().outputPath('accept.png') });
  await accept.click();
  await checkProfile(page, 'student', domain);
  expect(calls.map(call => call.action)).toEqual(['verify', '/rest/v1/rpc/accept_student_invitation']);
});

test.describe('iPhone PWA', () => {
  test.use({ userAgent: devices['iPhone 13'].userAgent, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  });
  test('recovers login without sessionStorage', async ({ page }) => signIn(page, 'trainer', true));
  test('recovers the student invitation without sessionStorage', async ({ page }) => signIn(page, 'student', true));
  test('Telegram bot code survives reload and signs in as student', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await botCode(page, true);
  });
  test('reppyapp.ru restores an existing student through Telegram bot code', async ({ page }) => botCode(page, true, domain));

  test('an expired form requests a fresh link before opening Telegram', async ({ page, context }) => {
    await mockAccount(context, 'trainer');
    await page.goto(app + '#/auth/sign-in');
    await page.getByRole('button', { name: 'Telegram и другие способы' }).click();
    await page.getByRole('button', { name: 'Войти по коду из Telegram' }).click();
    const open = page.getByRole('button', { name: 'Открыть @reppyappbot' });
    await expect(open).toBeEnabled();
    await page.clock.setFixedTime(new Date(Date.now() + 11 * 60_000));
    await open.click();
    await expect(page.getByRole('alert')).toContainText('Время входа истекло');
    await expect(open).toBeDisabled();
    await page.getByRole('button', { name: 'Запросить новый код' }).click();
    await expect(open).toBeEnabled();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('a late OAuth callback cannot invalidate a newer bot code', async ({ page, context }) => {
    const calls = await mockAccount(context, 'trainer');
    const params = await start(page);
    await page.goto(app + '#/auth/sign-in');
    await page.getByRole('button', { name: 'Telegram и другие способы' }).click();
    const begin = page.getByRole('button', { name: 'Войти по коду из Telegram' });
    const ready = page.getByRole('button', { name: 'Открыть @reppyappbot' });
    await begin.click();
    await expect(ready).toBeEnabled();
    const attempt = () => page.evaluate(() => localStorage.getItem('reppy-telegram-code'));
    const pending = await attempt();
    expect(pending).toBeTruthy();
    await page.goto(app + '?code=late&state=' + params.get('state'));
    await expect(page.getByRole('alert')).toContainText('Telegram');
    await begin.click();
    await expect(ready).toBeEnabled();
    expect(await attempt()).toBe(pending);
    expect(calls.map(call => call.action)).toEqual(['config']);
  });

  for (const reason of ['missing attempt', 'wrong state']) {
    test(`rejects callback with ${reason} before exchange`, async ({ page, context }) => {
      const calls = await mockAccount(context, 'trainer');
      if (reason === 'wrong state') await start(page, true);
      await page.goto(app + '?code=untrusted&state=' + 'x'.repeat(43));
      await expect(page.getByRole('alert')).toContainText('Telegram');
      await expect(page).toHaveURL(app + '#/auth/sign-in');
      const retry = page.getByRole('button', { name: 'Войти заново', exact: true });
      await expect(retry).toBeEnabled();
      await expect(retry).toBeInViewport();
      await page.screenshot({ path: test.info().outputPath('callback-error.png'), animations: 'disabled' });
      await retry.click();
      await expect(page).toHaveURL(url => url.origin + url.pathname === oauth);
      expect(calls.map(call => call.action)).toEqual(reason === 'wrong state' ? ['config', 'config'] : ['config']);
    });
  }
});
