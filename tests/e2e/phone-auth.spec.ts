import { expect, test } from '@playwright/test';
import { buildAuthPage } from './auth-page';

let html: string;
test.beforeAll(async () => { html = await buildAuthPage(); });

for (const mode of ['login', 'invite', 'register'] as const) {
  test(`SMS ${mode}`, async ({ page }, info) => {
    const token = 'q'.repeat(48);
    const phone = '+79001234567';
    const calls: string[] = [];
    await page.setViewportSize({ width: mode === 'invite' ? 360 : mode === 'login' ? 390 : 1280, height: 844 });
    await page.emulateMedia({ colorScheme: mode === 'invite' ? 'light' : 'dark' });
    await page.route('**/__phone__', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.route('https://qa.invalid/**', async route => {
      const path = new URL(route.request().url()).pathname;
      const body = route.request().postDataJSON();
      calls.push(path);
      if (path.endsWith('/get_student_invitation_preview')) {
        expect(body.p_token).toBe(token);
        return route.fulfill({ json: { studentName: 'Мария', trainerName: 'Александра Севастьянова', expiresAt: new Date(Date.now() + 86400000).toISOString() } });
      }
      if (path.endsWith('/otp')) {
        expect(body).toMatchObject({ phone, create_user: mode !== 'login' });
        return route.fulfill({ json: {} });
      }
      if (path.endsWith('/verify')) {
        expect(body).toMatchObject({ phone, type: 'sms' });
        if (body.token !== '012345') return route.fulfill({ status: 403, json: { code: 'otp_expired', message: 'expired' } });
        return route.fulfill({ json: { access_token: 'header.payload.signature', refresh_token: 'refresh', expires_in: 3600, token_type: 'bearer',
          user: { id: 'account', phone, phone_confirmed_at: new Date().toISOString() } } });
      }
      if (path.endsWith('/profiles')) return route.fulfill({ json: [] });
      if (path.endsWith('/accept_student_invitation')) expect(body.p_token).toBe(token);
      if (path.endsWith('/register_phone_trainer')) expect(body.p_display_name).toBe('Анна');
      return route.fulfill({ status: 400, json: { message: 'Сервис недоступен' } });
    });
    await page.goto('/__phone__#/' + (mode === 'invite' ? 'invite/' + token : 'auth/sign-in'));
    await page.getByRole('button', { name: 'Telegram и другие способы' }).click();
    await page.getByText('Войти по телефону', { exact: true }).click({ timeout: 5000 });
    if (mode === 'register') await page.getByText('Зарегистрироваться как тренер').click();
    await page.getByLabel('Номер телефона').fill('+7 701 123-45-67');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toContainText('российский мобильный');
    expect(calls).not.toContain('/auth/v1/otp');
    await page.getByLabel('Номер телефона').fill(mode === 'invite' ? '8 (900) 123-45-67' : '+7 (900) 123-45-67');
    await page.keyboard.press('Enter');
    const code = page.getByLabel('Код из SMS');
    await expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(page.getByText(/^Повторить через/)).toBeDisabled();
    await code.fill('111111');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Код неверный');
    await page.screenshot({ path: info.outputPath('otp.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (mode === 'login') return;
    await code.fill('012345');
    await page.keyboard.press('Enter');
    if (mode === 'invite') {
      await page.getByText('Принять приглашение', { exact: true }).click();
      await expect(page.getByRole('alert')).toHaveText('Не удалось принять приглашение. Попробуй ещё раз.');
      expect(calls.filter(path => path === '/rest/v1/rpc/accept_student_invitation')).toHaveLength(1);
      expect(calls).not.toContain('/rest/v1/rpc/register_phone_trainer');
    } else {
      await expect(page.getByLabel('Имя тренера')).toBeVisible();
      await page.reload();
      await page.getByLabel('Имя тренера').fill(' Анна ');
      await page.getByText('Создать кабинет тренера').click();
      await expect(page.getByRole('alert')).toContainText('Не удалось создать кабинет');
    }
  });
}

for (const role of ['trainer', 'student']) {
  test(`SMS link ${role}`, async ({ page }, info) => {
    const user = { id: 'account', email: 'private@users.reppy.invalid' };
    const session = { access_token: 'header.payload.signature', refresh_token: 'refresh', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user };
    await page.addInitScript(({ session, role }) => {
      if (!localStorage.getItem('sb-qa-auth-token')) localStorage.setItem('sb-qa-auth-token', JSON.stringify(session));
      localStorage.setItem('reppy-ui:theme', role === 'trainer' ? 'light' : 'dark');
    }, { session, role });
    await page.route('**/__phone__', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.route('https://qa.invalid/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/profiles')) return route.fulfill({ json: [{ id: user.id, role, display_name: 'Анна' }] });
      if (path.endsWith('/trainer_student_relationships')) return route.fulfill({ json: [{ id: 'relation', student_id: 'student', trainer_id: 'trainer', status: 'active' }] });
      if (path.endsWith('/students')) return route.fulfill({ json: [{ id: 'student', account_id: user.id, name: 'Анна' }] });
      if (path.endsWith('/user')) {
        expect(route.request().postDataJSON().phone).toBe('+79001234567');
        return route.fulfill({ json: user });
      }
      if (path.endsWith('/verify')) {
        expect(route.request().postDataJSON()).toMatchObject({ phone: '+79001234567', type: 'phone_change', token: '123456' });
        return route.fulfill({ json: { ...session, user: { ...user, phone: '79001234567', phone_confirmed_at: new Date().toISOString() } } });
      }
      return route.fulfill({ json: [] });
    });
    await page.goto('/__phone__#/' + role + '/profile');
    await page.getByText('Привязать телефон').click({ timeout: 5000 });
    await page.getByLabel('Номер телефона').fill('89001234567');
    await page.keyboard.press('Enter');
    await page.getByLabel('Код из SMS').fill('123456');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Телефон для входа')).toBeVisible();
    await page.reload();
    await expect(page.getByText('••• ••• 4567')).toBeVisible();
    if (role === 'student') await expect(page.getByText('Контактный телефон')).toBeVisible();
    await page.screenshot({ path: info.outputPath('linked.png'), animations: 'disabled' });
  });
}
