import { test, expect } from '@playwright/test';
import type { DemoState } from '../../app/reppy-data';
import { profileAction } from './profile-action';

for (const role of ['trainer', 'student']) {
  for (const [width, theme, mode] of [[360, 'dark', 'empty'], [390, 'light', 'duration'], [1280, 'dark', 'reps']] as const) {
    test(`save and finish ${mode} as ${role}, ${width}px`, async ({ page }, info) => {
      const empty = mode === 'empty';
      const removeBeforeAssign = empty && role === 'student';
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/');
      await page.getByRole('button', { name: 'Попробовать REPPY' }).click();
      if (theme === 'light') await profileAction(page, 'Включить светлую тему');
      await page.goto('/#/trainer/clients/artem/assign/new');
      await page.getByLabel('Название тренировки').fill('Техника жима');
      await page.getByRole('button', { name: 'Добавить упражнение', exact: true }).click();
      const picker = page.getByRole('dialog', { name: 'Добавить упражнения' });
      await picker.getByRole('button', { name: 'Добавить Жим лёжа', exact: true }).click();
      await picker.getByRole('button', { name: 'Готово' }).click();
      const card = page.locator('[data-route-active="true"] [data-exercise-card]');
      const rows = card.locator('.set-card, .set-columns');
      const add = card.getByRole('button', { name: /^Добавить подход —/ });
      const remove = card.getByRole('button', { name: /^Удалить последний подход —/ });
      const amount = card.locator('input[inputmode="numeric"]');
      const weight = card.getByLabel(/кг/i);
      const snapshot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
      await expect(add).toBeVisible();
      await expect(rows).toHaveCount(0);
      await card.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect.poll(() => add.evaluate(element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      })).toBe(true);
      await snapshot('plan');
      if (mode === 'duration') await card.getByLabel('Измерение', { exact: true }).selectOption('duration');
      await add.click();
      await expect(amount).toHaveValue('0');
      await expect(weight).toHaveValue('0');
      await amount.fill('8');
      await weight.fill('25');
      if (removeBeforeAssign) await remove.click();
      await page.getByRole('button', { name: 'Назначить тренировку', exact: true }).click();
      await expect(page).toHaveURL(/#\/trainer\/clients\/artem$/);
      const assignment = await page.evaluate(() => (JSON.parse(localStorage.getItem('reppy-demo-v0')!) as DemoState).assignments.at(-1)!);
      expect(assignment.workoutSnapshot.exercises[0].plannedSets).toEqual(removeBeforeAssign ? [] : [{ targetReps: 8, targetWeight: 25 }]);
      await page.goto(`/#/trainer/assignments/${assignment.id}/edit`);
      await page.reload();
      await expect(add).toBeVisible();
      await expect(amount).toHaveCount(removeBeforeAssign ? 0 : 1);
      if (empty && !removeBeforeAssign) {
        await remove.click();
        await expect(rows).toHaveCount(0);
        await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
        await expect(page).not.toHaveURL(/\/edit$/);
        await page.reload();
        await expect(page.getByText('Подходы не заданы')).toBeVisible();
      }
      if (role === 'student') await profileAction(page, 'Переключиться в роль ученика');
      await page.goto(`/#/${role}/workout/${assignment.id}`);
      await expect(add).toBeVisible();
      if (empty) {
        await expect(rows).toHaveCount(0);
        await expect(card).toContainText('Подходы не заданы');
        await add.click();
        await expect(amount).toHaveValue('0');
        await expect(weight).toHaveValue('0');
        await remove.click();
      } else {
        await expect(amount).toHaveValue('8');
        await amount.clear();
        await expect(amount).toHaveAttribute('placeholder', '0');
        await amount.press('Tab');
        await expect(amount).toHaveValue('0');
        await expect(weight).toHaveValue('25');
      }
      await page.reload();
      await expect(add).toBeVisible();
      if (empty) await expect(rows).toHaveCount(0);
      else {
        await expect(amount).toHaveValue('0');
        await expect(weight).toHaveValue('25');
      }
      await snapshot('active');
      await page.getByRole('button', { name: 'Завершить тренировку', exact: true }).click();
      await page.getByRole('button', { name: 'Подтвердить завершение' }).click();
      await expect(page).toHaveURL(role === 'student' ? /\/success\// : /\/sessions\//);
      const session = await page.evaluate((id) => (JSON.parse(localStorage.getItem('reppy-demo-v0')!) as DemoState)
        .sessions.find(item => item.assignmentId === id)!, assignment.id);
      expect(session.completedAt).toBeTruthy();
      expect(session.results).toEqual(empty ? [] : [{
        exerciseId: assignment.workoutSnapshot.exercises[0].id, setNumber: 1, actualReps: 0, actualWeight: 25, completed: false,
      }]);
      if (empty) expect(session.workoutSnapshot.exercises[0].plannedSets).toEqual([]);
      await page.goto(`/#/${role === 'student' ? 'student/calendar' : 'trainer'}/sessions/${session.id}`);
      await page.reload();
      await expect(page.locator('.result-exercises')).toContainText(empty ? 'Нет записанных подходов'
        : mode === 'duration' ? '0 сек. · 25 кг' : '0 повторов · 25 кг');
      await snapshot('result');
    });
  }
}
