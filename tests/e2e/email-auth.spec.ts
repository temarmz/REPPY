import { expect, test, type Page } from '@playwright/test';
import { buildAuthPage } from './auth-page';

test.use({ serviceWorkers: 'block' });
let html: string;
test.beforeAll(async () => { html = await buildAuthPage(); });
test.beforeEach(async ({ context }) => {
  await context.routeWebSocket('**/*', () => {});
  await context.route('**/*', route => route.abort());
  await context.route('https://app.test/logo-wordmark.png', route => route.fulfill({ path: 'public/logo-wordmark.png' }));
  await context.route(/^https:\/\/app\.test\/icons\/icon-[a-z-]+\.svg$/, route =>
    route.fulfill({ path: 'public' + new URL(route.request().url()).pathname }));
});

const token = 'ab_0'.repeat(12);
const email = 'alexander.long-address@example.com';
const longAddress = 'alexander.long-address.with.multiple.words.plus.test@training.example.com';
const confirmed = { id: 'account', email, email_confirmed_at: '2026-12-01T10:00:00Z' };
const session = {
  access_token: 'header.payload.signature', refresh_token: 'refresh', expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user: confirmed,
};
type Role = 'trainer' | 'student';
type Intent = 'register' | 'login' | 'invite' | 'existing' | 'link' | 'offer' | 'expired';
const legacyUser = { ...confirmed, email: 'old@users.reppy.invalid' };

async function setup(page: Page, intent: Intent, existing?: Role, invalid?: 'unconfirmed' | 'different', user = legacyUser) {
  const linkedAddress = intent === 'offer' ? longAddress : email;
  let role = existing;
  let name = 'Анна';
  let linked = false;
  const calls: string[] = [];
  if (intent === 'link' || intent === 'offer') {
    await page.addInitScript(session => {
      if (!localStorage.getItem('sb-qa-auth-token')) localStorage.setItem('sb-qa-auth-token', JSON.stringify(session));
    }, { ...session, user });
  }
  await page.context().route('**/__email__', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.context().route('https://qa.invalid/**', async route => {
    const path = new URL(route.request().url()).pathname.split('/').pop()!;
    const body = route.request().postDataJSON();
    calls.push(path);
    if (path === 'get_student_invitation_preview') {
      expect(body.p_token).toBe(token);
      if (intent === 'expired') return route.fulfill({ status: 400, json: { message: 'Invitation is not available: expired' } });
      return route.fulfill({ json: { studentName: 'Александр', trainerName: 'Александра Севастьянова', expiresAt: new Date(Date.now() + 86400000).toISOString() } });
    }
    if (path === 'otp') {
      expect(body).toMatchObject({ email, create_user: intent === 'register' || intent === 'invite' });
      return route.fulfill({ json: {} });
    }
    if (path === 'verify') {
      expect(body).toMatchObject({ email, type: 'email' });
      if (body.token !== '012345') return route.fulfill({ status: 403, json: { code: 'otp_expired', message: 'expired' } });
      return route.fulfill({ json: invalid === 'unconfirmed'
        ? { ...session, user: { ...confirmed, email_confirmed_at: null } } : session });
    }
    if (path === 'link-email') {
      expect(route.request().headers().authorization).toBe('Bearer ' + session.access_token);
      expect(body.email).toBe(linkedAddress);
      if (!body.code) return route.fulfill({ json: { status: 'sent' } });
      expect(body.code).toBe('012345');
      linked = true;
      return route.fulfill({ json: { status: 'linked' } });
    }
    if (path === 'token') {
      expect(linked).toBe(true);
      return route.fulfill({ json: invalid === 'different'
        ? { ...session, user: { ...confirmed, id: 'other' } } : { ...session, user: { ...confirmed, email: linkedAddress } } });
    }
    if (path === 'register_email_trainer') {
      expect(intent).toBe('register');
      expect(body.p_display_name).toBe('Александр Иванов');
      role = 'trainer';
      name = body.p_display_name;
      return route.fulfill({ json: { id: 'account', role, display_name: name } });
    }
    if (path === 'accept_student_invitation') {
      expect(body.p_token).toBe(token);
      if (intent === 'invite') {
        expect(body.p_display_name).toBe('Александр Иванов');
        name = body.p_display_name;
      }
      role = 'student';
      return route.fulfill({ json: { id: 'relation', status: 'active' } });
    }
    if (path === 'profiles') return route.fulfill({ json: role ? [{ id: user.id, role, display_name: name }] : [] });
    if (path === 'trainer_student_relationships' && role === 'student') return route.fulfill({ json: [{ id: 'relation', student_id: 'student', trainer_id: 'trainer', status: 'active' }] });
    if (path === 'students' && role === 'student') return route.fulfill({ json: [{ id: 'student', account_id: user.id, name }] });
    return route.fulfill({ json: [] });
  });
  const start = intent === 'offer' ? existing : intent === 'link' ? existing + '/profile' :
    ['invite', 'existing', 'expired'].includes(intent) ? 'invite/' + token : 'auth/sign-in';
  await page.goto('https://app.test/__email__#/' + start);
  return calls;
}

for (const intent of ['login', 'register', 'invite', 'existing'] as const) {
  test('email OTP ' + intent, async ({ page }, info) => {
    const invitation = intent === 'invite' || intent === 'existing';
    const role = invitation ? 'student' : 'trainer';
    await page.setViewportSize({ width: intent === 'invite' ? 360 : intent === 'existing' ? 1280 : 390, height: 844 });
    await page.addInitScript(theme => localStorage.setItem('reppy-ui:theme', theme), invitation ? 'light' : 'dark');
    const calls = await setup(page, intent, intent === 'existing' ? 'student' : intent === 'login' ? 'trainer' : undefined);
    const field = page.getByLabel('Электронная почта');
    const name = page.getByLabel('Имя и фамилия');
    if (intent === 'register') await page.getByRole('button', { name: 'Регистрация тренера' }).click();
    if (intent === 'existing') await page.getByRole('button', { name: 'Уже есть аккаунт? Войти', exact: true }).click();
    await expect(field).toBeVisible();
    if (intent === 'invite') await expect(name).toHaveValue('Александр');
    if (intent === 'register' || intent === 'invite') await name.fill('Александр Иванов');
    await expect(page.getByText('Продолжить через Telegram')).not.toBeVisible();
    await page.screenshot({ path: info.outputPath('entry.png'), scale: 'css', animations: 'disabled' });
    await field.fill(email.toUpperCase());
    await page.keyboard.press('Enter');
    const code = page.getByLabel('Введи 6 цифр');
    await expect(page.getByRole('heading', { name: 'Код из письма' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Закрыть приглашение' })).toHaveCount(0);
    await expect(code).toBeFocused();
    await expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(code).toHaveAttribute('inputmode', 'numeric');
    await expect(page.getByText(email, { exact: true })).toBeVisible();
    await expect(page.getByRole('timer')).toContainText(/^Запросить снова через [01]:[0-5][0-9]/);
    await expect(page.getByRole('button', { name: 'Отправить ещё раз' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('code.png'), scale: 'css', animations: 'disabled' });
    await code.fill('111111');
    await expect(page.getByRole('alert')).toContainText('Код неверный');
    await expect(code).toHaveValue('');
    await expect(code).toBeFocused();
    await expect(code).toHaveAttribute('aria-invalid', 'true');
    const invalidRing = await code.evaluate(field => {
      const style = getComputedStyle(field);
      return style.outlineColor === style.borderColor && style.outlineStyle !== 'none';
    });
    expect(invalidRing).toBe(true);
    await page.screenshot({ path: info.outputPath('retry.png'), scale: 'css', animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await code.fill('012 345');
    if (invitation) {
      const accept = page.getByRole('button', { name: 'Принять приглашение', exact: true });
      await expect(accept).toBeVisible();
      expect(calls).not.toContain('accept_student_invitation');
      if (intent === 'invite') {
        await expect(name).toHaveValue('Александр Иванов');
        await page.reload();
        await expect(accept).toBeVisible();
        await expect(name).toHaveValue('Александр Иванов');
      } else await expect(name).toHaveCount(0);
      await page.screenshot({ path: info.outputPath('accept.png'), scale: 'css', animations: 'disabled' });
      await accept.click();
    }
    await expect(page).toHaveURL(new RegExp('#/' + role + '$'));
    await page.reload();
    await expect(page).toHaveURL(new RegExp('#/' + role + '$'));
    await expect(field).toHaveCount(0);
    expect(calls.filter(action => action === 'verify')).toHaveLength(2);
    expect(calls.filter(action => action === 'register_email_trainer')).toHaveLength(intent === 'register' ? 1 : 0);
    expect(calls.filter(action => action === 'accept_student_invitation')).toHaveLength(invitation ? 1 : 0);
  });
}

test('correct email and return to existing code without sending another', async ({ page }, info) => {
  await page.clock.install();
  await page.setViewportSize({ width: 360, height: 640 });
  const calls = await setup(page, 'login', 'trainer');
  const address = page.getByLabel('Электронная почта');
  await address.fill(email);
  await page.keyboard.press('Enter');
  const code = page.getByLabel('Введи 6 цифр');
  await expect(code).toBeFocused();
  await page.getByRole('button', { name: 'Изменить почту' }).click();
  await expect(address).toHaveValue(email);
  await expect(address).toBeFocused();
  await expect(page.getByRole('button', { name: 'Получить код' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('change.png'), scale: 'css', animations: 'disabled' });
  await address.fill('corrected@example.com');
  await expect(page.getByRole('button', { name: 'Получить код', exact: true })).toBeEnabled();
  await address.fill(email);
  await page.clock.fastForward(61_000);
  await expect(page.getByRole('button', { name: 'Ввести код' })).toBeEnabled();
  await address.press('Enter');
  await expect(code).toBeFocused();
  await code.fill('012345');
  await expect(page).toHaveURL(/#\/trainer$/);
  expect(calls.filter(action => action === 'otp')).toHaveLength(1);
});

for (const role of ['student', 'trainer'] as const) {
  test('home email offer and account continuity ' + role, async ({ page }, info) => {
    const calls = await setup(page, 'offer', role, undefined, role === 'student' ? { ...legacyUser, email: '' } : legacyUser);
    const offer = page.getByRole('region', { name: 'Почта для входа' });
    const link = offer.getByRole('button', { name: 'Привязать почту' });
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => localStorage.setItem('reppy-ui:theme', theme), theme);
      await page.reload();
      await expect(link).toBeVisible();
      for (const width of [360, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(link).toHaveCSS('min-height', '48px');
        const [left, right] = await offer.getByRole('button').evaluateAll(buttons =>
          buttons.map(button => [(button as HTMLElement).offsetTop, (button as HTMLElement).offsetHeight]));
        expect(left).toEqual(right);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath(`${role}-${theme}-${width}.png`), scale: 'css', animations: 'disabled' });
      }
    }
    await page.setViewportSize({ width: 360, height: 800 });
    await page.context().setOffline(true);
    await expect(offer).toBeHidden();
    await page.context().setOffline(false);
    await link.click();
    await offer.getByText('Отмена', { exact: true }).click();
    await expect(link).toBeVisible();
    expect(calls).not.toContain('link-email');
    await link.click();
    const field = offer.getByLabel('Электронная почта');
    await expect(field).toBeFocused();
    await field.fill(longAddress.toUpperCase());
    await page.screenshot({ path: info.outputPath('address.png'), scale: 'css', animations: 'disabled' });
    await page.route('**/link-email', route => route.fulfill({ status: 409, json: { error: 'email_unavailable' } }), { times: 1 });
    await page.keyboard.press('Enter');
    await expect(offer.getByRole('alert')).toContainText('Эта почта уже привязана к другому аккаунту');
    await field.fill(longAddress);
    await page.keyboard.press('Enter');
    const code = offer.getByLabel('Введи 6 цифр');
    await expect(code).toBeVisible();
    await page.route('**/link-email', route => route.fulfill({ status: 400, json: { error: 'invalid_code' } }), { times: 1 });
    await code.fill('111111');
    await expect(offer.getByRole('alert')).toContainText('Код неверный');
    await page.screenshot({ path: info.outputPath('invalid-code.png'), scale: 'css', animations: 'disabled' });
    await code.fill('012345');
    await expect(offer).toHaveCount(0);
    const confirmation = page.getByRole('status').filter({ hasText: 'Почта привязана' });
    await expect(confirmation).toContainText(longAddress);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('success.png'), scale: 'css', animations: 'disabled' });
    await page.getByRole('button', { name: 'Профиль', exact: true }).click();
    await expect(page.getByLabel('Данные аккаунта')).toContainText(longAddress);
    await page.getByRole('button', { name: 'Главная', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('#/' + role + '$'));
    await expect(confirmation).toHaveCount(0);
    await page.reload();
    const profile = page.getByRole('button', { name: 'Профиль', exact: true });
    await expect(profile).toBeVisible();
    await expect(offer).toHaveCount(0);
    await profile.click();
    await expect(page.getByLabel('Данные аккаунта')).toContainText(longAddress);
    await page.screenshot({ path: info.outputPath('linked.png'), scale: 'css', animations: 'disabled' });
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('sb-qa-auth-token')!).user.id)).toBe(confirmed.id);
    expect(calls).toContain('token');
    expect(calls).not.toContain('otp');
  });

  test('started workout precedes email offer ' + role, async ({ page }, info) => {
    const now = new Date();
    const today = now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' });
    const workout = { id: 'test', name: 'Начатая тренировка', createdAt: now.toISOString(), exercises: [
      { id: 'instance', exerciseId: 'squat', name: 'Приседания', loadMode: 'external', measureType: 'reps',
        plannedSets: [{ targetReps: 8, targetWeight: 10 }] },
    ] };
    const fixtures = {
      students: [{ id: 'student', account_id: role === 'student' ? 'account' : 'learner', name: 'Тест' }],
      trainer_student_relationships: [{ id: 'relation', student_id: 'student', trainer_id: role === 'trainer' ? 'account' : 'coach', status: 'active' }],
      assignments: [{ id: 'lesson', relationship_id: 'relation', assigned_at: workout.createdAt, scheduled_for: today,
        format: 'online', status: 'assigned', workout_snapshot: workout, revision: 1 }],
      workout_sessions: [{ id: 'started', assignment_id: 'lesson', workout_snapshot: workout, recorded_by_role: role,
        started_at: workout.createdAt, completed_at: null, revision: 1 }],
    };
    for (const [table, json] of Object.entries(fixtures)) {
      await page.route(url => url.pathname.endsWith('/' + table), route => route.fulfill({ json }));
    }
    await setup(page, 'offer', role);
    const title = page.getByText(workout.name, { exact: true });
    const offer = page.getByRole('region', { name: 'Почта для входа' });
    await expect(title).toBeVisible();
    await expect(offer).toBeVisible();
    await page.screenshot({ path: info.outputPath('priority.png'), scale: 'css', animations: 'disabled' });
    expect((await title.boundingBox())!.y).toBeLessThan((await offer.boundingBox())!.y);
  });

  test('defer email offer for this account only ' + role, async ({ page, context }, info) => {
    const calls = await setup(page, 'offer', role);
    await page.getByRole('button', { name: 'Позже' }).click();
    await page.reload();
    const profile = page.getByRole('button', { name: 'Профиль', exact: true });
    await expect(profile).toBeVisible();
    await expect(page.getByText('Добавь почту для входа')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('later.png'), scale: 'css', animations: 'disabled' });
    await profile.click();
    await page.getByRole('button', { name: 'Привязать почту' }).click();
    await expect(page.getByLabel('Электронная почта')).toBeVisible();
    expect(calls).not.toContain('link-email');
    await page.getByRole('button', { name: 'Выйти из аккаунта' }).click();
    const logout = page.waitForRequest(request => new URL(request.url()).pathname === '/auth/v1/logout');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Выйти', exact: true }).click();
    expect(new URL((await logout).url()).searchParams.get('scope')).toBe('local');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('sb-qa-auth-token'))).toBeNull();
    await page.goto('https://app.test/__email__#/' + role);
    await page.reload();
    await expect(profile).toBeVisible();
    await expect(page.getByText('Добавь почту для входа')).toHaveCount(0);
    await page.evaluate(() => localStorage.removeItem('sb-qa-auth-token'));
    await page.close();
    const second = await context.newPage();
    await setup(second, 'offer', role, undefined, { ...legacyUser, id: 'another-account' });
    await expect(second.getByText('Добавь почту для входа')).toBeVisible();
  });

  test('unconfirmed real address is not replaced ' + role, async ({ page }) => {
    await setup(page, 'offer', role, undefined, { ...confirmed, email_confirmed_at: '' });
    const profile = page.getByRole('button', { name: 'Профиль', exact: true });
    await expect(profile).toBeVisible();
    await expect(page.getByText('Добавь почту для входа')).toHaveCount(0);
    await profile.click();
    await expect(page.getByText('Почта ещё не подтверждена.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Привязать почту' })).toHaveCount(0);
  });

  test('attach email to ' + role, async ({ page }) => {
    const calls = await setup(page, 'link', role);
    await page.getByText('Привязать почту', { exact: true }).click();
    await expect(page.getByText(/users\.reppy\.invalid/)).toHaveCount(0);
    await page.getByLabel('Электронная почта').fill(email);
    await page.getByText('Получить код', { exact: true }).click();
    await page.getByLabel('Введи 6 цифр').fill('012345');
    const linkedEmail = page.getByLabel('Данные аккаунта').getByText(email, { exact: true });
    await expect(linkedEmail).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Почта привязана' })).toBeVisible();
    await page.reload();
    await expect(page.getByText('Почта привязана')).toHaveCount(0);
    await expect(linkedEmail).toBeVisible();
    expect(calls.filter(value => value === 'link-email')).toHaveLength(2);
    expect(calls).toContain('token');
    expect(calls).not.toContain('otp');
  });
}

test('expired invitation does not send an email', async ({ page }) => {
  const calls = await setup(page, 'expired');
  await expect(page.getByText(/ист[её]к|устарела/i).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Проверить ещё раз' })).toHaveCount(0);
  expect(calls).not.toContain('otp');
  await expect(page.getByLabel('Электронная почта')).toHaveCount(0);
});

for (const invalid of ['unconfirmed', 'different'] as const) {
  test('never persist an inconsistent auth response: ' + invalid, async ({ page }) => {
    const link = invalid === 'different';
    const calls = await setup(page, link ? 'link' : 'login', 'student', invalid);
    if (link) await page.getByText('Привязать почту', { exact: true }).click();
    await page.getByLabel('Электронная почта').fill(email);
    await page.getByText('Получить код', { exact: true }).click();
    await page.getByLabel('Введи 6 цифр').fill('012345');
    await expect(page.getByRole('alert')).toBeVisible();
    expect(calls).toContain(link ? 'token' : 'verify');
    const currentId = () => page.evaluate(() => JSON.parse(localStorage.getItem('sb-qa-auth-token') || 'null')?.user?.id);
    expect(await currentId()).toBe(link ? 'account' : undefined);
    await page.reload();
    if (link) await expect(page.getByText('Привязать почту', { exact: true })).toBeVisible();
    else await expect(page.getByLabel('Электронная почта')).toBeVisible();
    expect(await currentId()).toBe(link ? 'account' : undefined);
  });
}

for (const failure of ['network', 'server', 'malformed'] as const) {
  test('retry invitation after ' + failure, async ({ page }, info) => {
    const previews: string[] = [];
    await page.setViewportSize({ width: failure === 'network' ? 360 : failure === 'server' ? 390 : 1280, height: 800 });
    await page.addInitScript(theme => localStorage.setItem('reppy-ui:theme', theme), failure === 'server' ? 'light' : 'dark');
    await page.route('**/rpc/get_student_invitation_preview', route => {
      previews.push(route.request().postDataJSON().p_token);
      if (previews.length > 1) return route.fallback();
      if (failure === 'network') return route.abort('connectionfailed');
      if (failure === 'server') return route.fulfill({ status: 503, json: { message: 'Invitation is not available: invalid' } });
      return route.fulfill({ json: { studentName: 123, trainerName: 'Анна', expiresAt: 'bad-date' } });
    });
    const calls = await setup(page, 'invite');
    await expect(page.getByRole('heading', { name: 'Не удалось проверить приглашение' })).toBeVisible();
    await expect(page.getByText('Ссылка не работает')).toHaveCount(0);
    if (failure === 'network') await expect(page.getByRole('alert')).toContainText('Связь прервалась');
    if (failure === 'server') await expect(page.getByRole('alert')).toContainText('Сервер REPPY временно недоступен');
    await expect(page.getByRole('button', { name: 'На главную' })).toBeEnabled();
    await expect(page.getByLabel('Электронная почта')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('preview-retry.png'), fullPage: true, scale: 'css' });
    await page.getByRole('button', { name: 'Проверить ещё раз' }).press('Enter');
    await expect(page.getByLabel('Имя и фамилия')).toHaveValue('Александр');
    expect(previews).toEqual([token, token]);
    expect(calls).not.toContain('otp');
    await page.screenshot({ path: info.outputPath('preview-restored.png'), fullPage: true, scale: 'css' });
  });
}

test('retry accepting invitation after service failure without a new code', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const calls = await setup(page, 'invite');
  const name = page.getByLabel('Имя и фамилия');
  await name.fill('Александр Иванов');
  await page.getByLabel('Электронная почта').fill(email);
  await page.getByRole('button', { name: 'Получить код' }).click();
  await page.getByLabel('Введи 6 цифр').fill('012345');
  const accept = page.getByRole('button', { name: 'Принять приглашение', exact: true });
  for (const message of ['Service unavailable', 'Invitation is not available: expired']) {
    await page.route('**/rpc/accept_student_invitation', route => route.fulfill({ status: 503, json: { message } }), { times: 1 });
    await accept.click();
    await expect(page.getByRole('alert')).toContainText('Сервер REPPY временно недоступен');
    await expect(name).toHaveValue('Александр Иванов');
  }
  await page.screenshot({ path: info.outputPath('accept-retry.png'), fullPage: true, scale: 'css' });
  await accept.click();
  await expect(page).toHaveURL(/#\/student$/);
  await page.reload();
  await expect(page).toHaveURL(/#\/student$/);
  expect(calls.filter(action => action === 'verify')).toHaveLength(1);
  expect(calls.filter(action => action === 'otp')).toHaveLength(1);
});

test('return home while retrying the same invitation', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route('**/rpc/get_student_invitation_preview', async route => {
    if (++calls > 1) await pending;
    await route.fulfill({ status: 403, json: { message: 'Forbidden' } });
  });
  await setup(page, 'invite');
  try {
    await page.getByRole('button', { name: 'Проверить ещё раз' }).click();
    await expect(page.getByRole('button', { name: 'Проверяем приглашение…' })).toBeDisabled();
    await page.getByRole('button', { name: 'На главную' }).click();
    await expect(page.getByRole('button', { name: 'Войти в REPPY' })).toBeVisible();
  } finally { release(); }
});

for (const intent of ['login', 'link'] as const) {
  test('distinguish code errors from network and service failures during ' + intent, async ({ page }, info) => {
    const calls = await setup(page, intent, 'trainer');
    if (intent === 'link') await page.getByRole('button', { name: 'Привязать почту' }).click();
    await page.getByLabel('Электронная почта').fill(email);
    await page.getByRole('button', { name: 'Получить код' }).click();
    const code = page.getByLabel('Введи 6 цифр');
    await expect(code).toBeVisible();
    const endpoint = intent === 'link' ? '**/functions/v1/link-email' : '**/auth/v1/verify';
    const failure = page.getByRole('alert');
    for (const [digits, status, expected] of [
      ['111111', 0, 'Связь прервалась'],
      ['222222', 503, 'Сервер REPPY временно недоступен'],
      ['333333', 400, 'Не удалось проверить код'],
      ['444444', 429, 'Слишком много попыток'],
      ['555555', 400, 'Код неверный или устарел'],
    ] as const) {
      await page.route(endpoint, route => {
        if (!status) return route.abort('connectionfailed');
        const error = digits === '555555' ? 'invalid_code' : 'unexpected_failure';
        return route.fulfill({ status, json: intent === 'link' ? { error } : { error_code: error } });
      }, { times: 1 });
      await code.fill(digits);
      await expect(failure).toContainText(expected);
      await expect(code).toHaveValue(digits === '555555' ? '' : digits);
      await expect(code).toHaveAttribute('aria-invalid', String(digits === '555555'));
      if (status === 503) await page.screenshot({ path: info.outputPath('code-service-error.png'), fullPage: true, scale: 'css' });
    }
    await page.route(endpoint, route => route.abort('connectionfailed'), { times: 1 });
    await code.fill('012345');
    await page.getByRole('button', { name: 'Проверить ещё раз' }).click();
    if (intent === 'login') await expect(page).toHaveURL(/#\/trainer$/);
    else await expect(page.getByLabel('Данные аккаунта')).toContainText(email);
    expect(calls.filter(action => action === 'otp')).toHaveLength(intent === 'login' ? 1 : 0);
  });
}

test('resend and expiry of the active email code', async ({ page }, info) => {
  await page.clock.install();
  const calls = await setup(page, 'login', 'trainer');
  const field = page.getByLabel('Электронная почта');
  await field.fill(email);
  await field.press('Enter');
  const code = page.getByLabel('Введи 6 цифр');
  await code.fill('123');
  await page.clock.fastForward(61_000);
  const resend = page.getByRole('button', { name: 'Отправить ещё раз' });
  await expect(resend).toBeEnabled();
  await page.screenshot({ path: info.outputPath('resend.png'), scale: 'css', animations: 'disabled' });
  await resend.click();
  await expect(page.getByRole('timer')).toBeVisible();
  await expect(code).toHaveValue('');
  await expect(code).toBeFocused();
  await expect(resend).toHaveCount(0);
  await page.getByRole('button', { name: 'Изменить почту' }).click();
  await page.clock.fastForward(580_000);
  await expect(page.getByRole('button', { name: 'Ввести код' })).toBeEnabled();
  await page.clock.fastForward(21_000);
  await expect(page.getByRole('button', { name: 'Получить код' })).toBeEnabled();
  expect(calls.filter(action => action === 'otp')).toHaveLength(2);
  expect(calls).not.toContain('verify');
});

test('close a student invitation before requesting a code', async ({ page }) => {
  const calls = await setup(page, 'invite');
  await page.getByLabel('Электронная почта').fill(email);
  await page.getByRole('button', { name: 'Закрыть приглашение' }).click();
  await expect(page).toHaveURL(/#\/auth\/sign-in$/);
  await expect(page.getByRole('heading', { name: 'Вход', exact: true })).toBeVisible();
  await expect(page.getByLabel('Электронная почта')).toHaveValue('');
  await expect(page.getByLabel('Имя и фамилия')).toHaveCount(0);
  expect(calls).not.toContain('otp');
  expect(calls).not.toContain('verify');
  expect(calls).not.toContain('register_email_trainer');
  expect(calls).not.toContain('accept_student_invitation');
});

test('open a student invitation from the login screen', async ({ page }, info) => {
  const calls = await setup(page, 'login');
  await page.getByRole('button', { name: 'Ученик по приглашению' }).click();
  const link = page.getByLabel('Вставь ссылку от тренера');
  await expect(link).toBeFocused();
  for (const invalid of ['https://reppyapp.ru/#/invite/broken', 'https://reppyapp.ru.example.org/#/invite/' + token,
    'https://app.test/__email__#/invite/' + token]) {
    await link.fill(invalid);
    await link.press('Enter');
    await expect(link).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('alert')).toContainText('Вставь полную ссылку');
    expect(calls).not.toContain('get_student_invitation_preview');
  }
  await page.screenshot({ path: info.outputPath('manual-invite.png'), scale: 'css', animations: 'disabled' });
  await link.fill('https://reppyapp.ru/#/invite/' + token);
  await link.press('Enter');
  await expect(page.getByRole('heading', { name: 'Александра Севастьянова' })).toBeVisible();
  await expect(page.getByLabel('Имя и фамилия')).toHaveValue('Александр');
  expect(calls).not.toContain('otp');
  expect(calls).not.toContain('accept_student_invitation');
});

for (const theme of ['light', 'dark']) {
  test('email and code layouts ' + theme, async ({ page }, info) => {
    await page.addInitScript(theme => localStorage.setItem('reppy-ui:theme', theme), theme);
    await setup(page, 'login');
    const address = page.getByLabel('Электронная почта');
    const capture = async (step: string) => {
      for (const width of [360, 390, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath(`${step}-${theme}-${width}.png`), scale: 'css', animations: 'disabled' });
      }
    };
    await expect(address).toBeVisible();
    const contrast = await address.evaluate(field => {
      const luminance = (color: string) => {
        const [r, g, b] = color.match(/\d+/g)!.slice(0, 3).map(Number).map(value => value / 255)
          .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const border = luminance(getComputedStyle(field).borderColor);
      const card = luminance(getComputedStyle(field.closest('.auth-card')!).backgroundColor);
      return (Math.max(border, card) + 0.05) / (Math.min(border, card) + 0.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(3);
    await capture('entry');
    await address.fill('invalid');
    await address.press('Enter');
    await expect(address).toHaveAttribute('aria-invalid', 'true');
    await expect(address).toBeFocused();
    await expect(page.getByRole('alert')).toContainText('Проверь адрес');
    await address.fill(longAddress);
    await page.route('**/auth/v1/otp', route => route.fulfill({ json: {} }));
    await address.press('Enter');
    const code = page.getByLabel('Введи 6 цифр');
    await expect(code).toBeFocused();
    await expect(page.getByText(longAddress, { exact: true })).toBeVisible();
    await code.fill('0123');
    await capture('code');
    await page.route('**/auth/v1/verify', route => route.fulfill({ status: 403, json: { error_code: 'otp_invalid' } }));
    await code.pressSequentially('45');
    await expect(code).toHaveValue('');
    await expect(code).toBeFocused();
    await capture('retry');
  });
}

test('respect server retry delay and verify the same link code without another email', async ({ page }) => {
  await page.clock.install();
  const calls = await setup(page, 'link', 'student');
  await page.getByRole('button', { name: 'Привязать почту' }).click();
  const address = page.getByLabel('Электронная почта');
  await address.fill(email);
  const rateLimit = () => page.route('**/link-email', route => route.fulfill({
    status: 429, json: { error: 'rate_limited', retryAfterSeconds: 30 },
  }), { times: 1 });
  await rateLimit();
  await address.press('Enter');
  const timer = page.getByRole('timer');
  await expect(timer).toContainText('Запросить снова через');
  await address.press('Enter');
  expect(calls).not.toContain('link-email');
  await page.clock.fastForward(31_000);
  await page.getByRole('button', { name: 'Получить код' }).click();
  const code = page.getByLabel('Введи 6 цифр');
  await expect(code).toBeFocused();
  await rateLimit();
  await code.fill('012345');
  const retry = page.getByRole('button', { name: 'Проверить ещё раз' });
  await expect(timer).toContainText('Слишком много попыток. Проверить через');
  await page.clock.fastForward(15_000);
  await expect(timer).toContainText(/0:1[0-5]/);
  await expect(retry).toHaveCount(0);
  await code.press('Enter');
  expect(calls.filter(action => action === 'link-email')).toHaveLength(1);
  await page.clock.fastForward(16_000);
  await expect(retry).toBeEnabled();
  await expect(code).toHaveValue('012345');
  await expect(timer).toContainText('Запросить снова через');
  await retry.click();
  await expect(page.getByLabel('Данные аккаунта')).toContainText(email);
  expect(calls.filter(action => action === 'link-email')).toHaveLength(2);
});

for (const state of ['matching', 'different', 'unconfirmed', 'changed-id'] as const) {
  test('lost OTP response checks saved session once: ' + state, async ({ page }) => {
    const calls = await setup(page, 'invite');
    let attempts = 0;
    let refreshes = 0;
    await page.route('**/auth/v1/verify', async route => {
      attempts++;
      // Simulate another tab committing a session while this response is lost.
      const user = state === 'different' ? { ...confirmed, email: 'another@example.com' }
        : state === 'unconfirmed' ? { ...confirmed, email_confirmed_at: null } : confirmed;
      await page.evaluate(saved => localStorage.setItem('sb-qa-auth-token', JSON.stringify(saved)), { ...session, user });
      return route.abort('connectionfailed');
    });
    await page.route('**/auth/v1/token?*', route => {
      refreshes++;
      return route.fulfill({ json: state === 'changed-id' ? { ...session, user: { ...confirmed, id: 'another' } } : session });
    });
    await page.getByLabel('Имя и фамилия').fill('Александр Иванов');
    await page.getByLabel('Электронная почта').fill(email);
    await page.getByRole('button', { name: 'Получить код' }).click();
    const code = page.getByLabel('Введи 6 цифр');
    await code.fill('012345');
    const accept = page.getByRole('button', { name: 'Принять приглашение', exact: true });
    if (state === 'matching') {
      await expect(accept).toBeVisible();
      await expect(page.getByLabel('Имя и фамилия')).toHaveValue('Александр Иванов');
    } else {
      await expect(page.getByRole('alert')).toContainText('Связь прервалась');
      await expect(code).toHaveValue('012345');
      await expect(accept).toHaveCount(0);
    }
    expect(attempts).toBe(1);
    expect(refreshes).toBe(state === 'matching' || state === 'changed-id' ? 1 : 0);
    expect(calls.filter(action => action === 'otp')).toHaveLength(1);
    expect(calls).not.toContain('accept_student_invitation');
  });
}
