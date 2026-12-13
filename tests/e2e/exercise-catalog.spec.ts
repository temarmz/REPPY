import { expect, test } from '@playwright/test';
import { build } from 'vite';

test.use({ serviceWorkers: 'block' });
const files = new Map<string, string | Buffer>();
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

for (const [role, width, theme] of [
  ['trainer', 360, 'dark'], ['trainer', 390, 'light'], ['trainer', 1280, 'dark'], ['student', 390, 'dark'],
] as const) {
  test(`каталог сервера и результат с архивным упражнением, ${role} ${width} ${theme}`, async ({ page, context, baseURL }, info) => {
    await page.setViewportSize({ width, height: 844 });
    const user = { id: role };
    await page.addInitScript(({ user, theme }) => {
      localStorage.setItem('sb-qa-auth-token', JSON.stringify({ access_token: 'header.payload.signature', refresh_token: 'refresh',
        expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user }));
      localStorage.setItem('reppy-ui:theme', theme);
    }, { user, theme });
    await context.routeWebSocket('**/*', () => {});
    await page.route(baseURL + '/**', route => {
      const { pathname } = new URL(route.request().url());
      const body = files.get(pathname === '/' ? '/index.html' : pathname);
      if (!body) return route.continue();
      return route.fulfill({ body, contentType: pathname.endsWith('.js') ? 'text/javascript' : pathname.endsWith('.css') ? 'text/css' : 'text/html' });
    });
    const createdAt = '2026-10-07T10:00:00Z';
    const definition = { id: crypto.randomUUID(), slug: 'old-row', owner_id: null, archived_at: createdAt, name: 'Архивная тяга',
      primary_muscle: 'Спина', muscle_groups: ['Спина'], equipment: 'Блок', measure_type: 'reps', load_mode: 'external' };
    const current = { ...definition, id: crypto.randomUUID(), slug: 'new-row', name: 'Тяга блока сидя', archived_at: null };
    const pullover = { ...current, id: crypto.randomUUID(), slug: 'pullover', name: 'Пуловер' };
    const own = { ...pullover, id: crypto.randomUUID(), owner_id: 'trainer', slug: null, equipment: 'Гантель' };
    const exercise = { id: crypto.randomUUID(), exerciseId: definition.id, name: 'Тяга на нижнем блоке', primaryMuscle: 'Спина', equipment: 'Блок',
      loadMode: 'external', measureType: 'reps', plannedSets: [{ targetReps: 8, targetWeight: 40 }] };
    const workout = { id: 'plan', name: 'Тренировка спины', createdAt, exercises: [exercise] };
    const tables: Record<string, unknown[]> = {
      profiles: [{ id: user.id, role, display_name: 'Анна' }],
      trainer_student_relationships: [{ id: 'relation', student_id: 'child', trainer_id: 'trainer', status: 'active', color: 'lime' }],
      students: [{ id: 'child', account_id: 'student', name: 'Мария' }],
      exercise_definitions: [definition, current, pullover, ...(role === 'trainer' ? [own] : [])],
      assignments: [{ id: 'lesson', relationship_id: 'relation', assigned_at: createdAt, scheduled_for: createdAt.slice(0, 10),
        format: 'online', status: 'completed', workout_snapshot: workout, revision: 1 }],
      workout_sessions: [{ id: 'finished', assignment_id: 'lesson', recorded_by_role: 'student', started_at: createdAt,
        completed_at: '2026-10-07T11:00:00Z', workout_snapshot: workout, revision: 1 }],
      set_results: [{ session_id: 'finished', exercise_instance_id: exercise.id, set_number: 1, actual_reps: 9, actual_weight: 42, completed: true }],
    };
    await page.route('https://qa.invalid/**', route => {
      const request = route.request();
      const table = new URL(request.url()).pathname.split('/').pop()!;
      if (table === 'assignments' && request.method() === 'POST') {
        const row = request.postDataJSON();
        expect(row.workout_snapshot.exercises.map((item: typeof exercise) => item.exerciseId)).toEqual([definition.id, current.id, own.id]);
        tables.assignments.push({ ...row, revision: 1 });
        return route.fulfill({ status: 201 });
      }
      return route.fulfill({ json: tables[table] ?? [] });
    });
    await page.goto('/#/' + role + '/assignments/lesson');
    await expect(page.locator('.result-exercises')).toContainText(exercise.name);
    await page.reload();
    await expect(page.locator('.result-exercises')).toContainText('42 кг');
    await expect(page.locator('.result-exercises')).toContainText(exercise.name);
    await page.screenshot({ path: info.outputPath('history.png'), animations: 'disabled' });
    await page.getByRole('button', { name: 'Прогресс упражнения' }).click();
    await expect(page).toHaveURL(/progress\/old-row\?/);
    if (role === 'student') return;

    await page.goto('/#/trainer/exercises');
    await expect(page.locator('.picker-exercise-row')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Редактировать Пуловер' })).toBeVisible();
    await expect(page.locator('.picker-list')).toContainText(current.name);
    await page.goto('/#/trainer/assignments/lesson/repeat');
    await page.getByRole('button', { name: 'Добавить упражнение', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Добавить упражнения' });
    await expect(picker.locator('.picker-exercise-row')).toHaveCount(2);
    const edit = picker.getByRole('button', { name: 'Редактировать Пуловер' });
    await expect(edit).toHaveCSS('width', '44px');
    await expect(edit).toHaveCSS('height', '44px');
    const ink = await edit.evaluate(button => getComputedStyle(button).color);
    await expect(edit.locator('.ui-icon')).toHaveCSS('background-color', ink);
    await page.screenshot({ path: info.outputPath('picker.png'), animations: 'disabled' });
    await picker.getByRole('button', { name: 'Добавить ' + current.name }).click();
    await picker.getByRole('button', { name: 'Добавить Пуловер' }).click();
    await picker.getByRole('button', { name: 'Готово' }).click();
    await expect(page.locator('.plan-exercise-card:visible')).toHaveCount(3);
    await expect(page.locator('.plan-exercise-card:visible').first()).toContainText(exercise.name);
    await expect(page.locator('.plan-exercise-card:visible').nth(1)).not.toContainText('Пользовательское');
    await expect(page.locator('.plan-exercise-card:visible').last()).toContainText('Пользовательское');
    await page.getByRole('button', { name: 'Назначить тренировку' }).click();
    await expect.poll(() => tables.assignments.length).toBe(2);
    await expect(page.locator('.readonly-exercise-card:visible')).toHaveCount(3);
    await page.reload();
    const saved = page.locator('.readonly-exercise-card:visible');
    await expect(saved).toHaveCount(3);
    await expect(saved.first()).toContainText(exercise.name);
    await expect(saved.first()).toContainText('42 кг');
    await expect(saved.nth(1)).toContainText(current.name);
    await expect(saved.last()).toContainText(own.equipment);
    await page.screenshot({ path: info.outputPath('repeat.png'), animations: 'disabled' });
  });
}
