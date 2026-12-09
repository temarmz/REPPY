import { test, expect, type Page } from '@playwright/test';
import { createInitialState, createWorkoutSession, type DemoState } from '../../app/reppy-data';

async function seedProgress(page: Page, count = 3, route = '/trainer/clients/artem/progress') {
  const state = createInitialState();
  state.loggedIn = true;
  const assignment = state.assignments.find((item) => item.id === 'assignment-artem-push-today')!;
  state.sessions = Array.from({ length: count }, (_, index) => {
    const session = createWorkoutSession(assignment, assignment.workoutSnapshot, 'student');
    const date = new Date();
    date.setDate(date.getDate() - index * 7 - 1);
    session.id = `progress-${index}`;
    session.completedAt = date.toISOString();
    session.comment = 'Контрольный комментарий к тренировке';
    session.mood = 'good';
    session.results[0] = { ...session.results[0], completed: true, actualWeight: 80 - index * 2.5, actualReps: 8 };
    session.results[1] = { ...session.results[1], completed: true, actualWeight: 80 - index * 2.5, actualReps: 7 };
    return session;
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Попробовать REPPY' })).toBeVisible();
  await page.evaluate((value) => localStorage.setItem('reppy-demo-v0', JSON.stringify(value)), state);
  await page.goto('/#' + route);
  await page.reload();
  await expect(page.getByRole('region', { name: /^(Прогресс по упражнениям|Последний прогресс)$/ })).toBeVisible();
}

test('ученик открывает свой прогресс с главной и результата тренировки', async ({ page }) => {
  await seedProgress(page, 3, '/student');
  const section = progressSection(page);
  await expect(section).toContainText('+2,5 кг');
  await section.getByRole('button', { name: /Жим лёжа/ }).click();
  await expect(page).toHaveURL(/#\/student\/progress\/bench-press/);
  await expect(page.locator('.bottom-nav').getByRole('button', { name: 'Главная', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Мой прогресс')).toBeVisible();
  await expect(page.locator('.progress-chart')).toBeVisible();
  await page.getByRole('button', { name: 'Открыть тренировку' }).click();
  await expect(page).toHaveURL(/#\/student\/calendar\/sessions\/progress-0$/);
  const progressButton = page.locator('.result-exercises article').first().getByRole('button', { name: 'Прогресс упражнения' });
  await expect(progressButton).toBeVisible();
  await progressButton.click();
  await expect(page).toHaveURL(/#\/student\/progress\/bench-press/);
  await expect(page.locator('.progress-chart')).toBeVisible();
});

const progressSection = (page: Page) => page.getByRole('region', { name: /^(Прогресс по упражнениям|Последний прогресс)$/ });

test('целые деления для повторов сохраняют дробные деления для веса и секунд', async ({ page }) => {
  await seedProgress(page, 1);
  await page.evaluate(() => {
    const state: DemoState = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
    const [session] = state.sessions;
    const [exercise] = session.workoutSnapshot.exercises;
    const result = session.results[0];
    result.actualReps = 10;
    result.actualWeight = 80.5;
    session.workoutSnapshot.exercises.push(
      { ...exercise, id: 'bodyweight', exerciseId: 'push-up', name: 'Отжимания', loadMode: 'bodyweight' },
      { ...exercise, id: 'duration', exerciseId: 'plank', name: 'Планка', loadMode: 'bodyweight', measureType: 'duration' },
    );
    session.results.push(
      { ...result, exerciseId: 'bodyweight', actualWeight: 0 },
      { ...result, exerciseId: 'duration', actualWeight: 0 },
    );
    localStorage.setItem('reppy-demo-v0', JSON.stringify(state));
  });
  await page.reload();

  const ticks = (unit: string) => page.getByRole('group', { name: `График результатов · ${unit}`, exact: true }).locator('g > text');
  await progressSection(page).getByRole('button', { name: /Жим лёжа/ }).click();
  await expect(page.locator('.progress-point-marker')).toHaveCount(2);
  await expect(ticks('кг')).toHaveText(['0', '44,5', '89']);
  await expect(ticks('Повторы')).toHaveText(['0', '6', '12']);
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await progressSection(page).getByRole('button', { name: /Отжимания/ }).click();
  await expect(ticks('Повторы')).toHaveText(['0', '6', '12']);
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await progressSection(page).getByRole('button', { name: /Планка/ }).click();
  await expect(ticks('сек.')).toHaveText(['0', '5,5', '11']);
});

test('близкие занятия сохраняют общие маркеры, линию и выбор каждой точки', async ({ page, hasTouch }) => {
  await seedProgress(page, 6);
  await page.evaluate((dates) => {
    const state: DemoState = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
    state.sessions.forEach((session, index) => { session.completedAt = dates[index]; });
    localStorage.setItem('reppy-demo-v0', JSON.stringify(state));
  }, [
    '2026-01-31T12:00:00Z', '2026-01-31T00:00:00Z',
    '2026-01-16T12:00:00Z', '2026-01-16T00:00:00Z',
    '2026-01-01T12:00:00Z', '2026-01-01T00:00:00Z',
  ]);
  await page.reload();
  await progressSection(page).getByRole('button', { name: /Жим лёжа/ }).click();

  const panels = ['кг', 'Повторы'].map((unit) => page.getByRole('group', { name: `График результатов · ${unit}`, exact: true }));
  const points = panels.map((panel) => panel.getByRole('button'));
  const verifyMarkers = async (indices: number[]) => {
    for (const [index, panel] of panels.entries()) {
      await expect(points[index]).toHaveCount(6);
      await expect.poll(() => points[index].evaluateAll((buttons) =>
        buttons.flatMap((button, pointIndex) => button.querySelector('.progress-point-marker') ? [pointIndex] : []),
      )).toEqual(indices);
      const gaps = await panel.locator('.progress-point-marker').evaluateAll((markers) => {
        const bounds = markers.map((marker) => marker.getBoundingClientRect());
        return bounds.slice(1).map((mark, pointIndex) => mark.left - bounds[pointIndex].right);
      });
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(4);
    }
  };
  for (const width of [360, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await verifyMarkers([0, 2, 5]);
  }
  await page.setViewportSize({ width: 390, height: 900 });
  await expect.poll(() => panels[0].evaluate(panel => (panel as SVGSVGElement).viewBox.baseVal.width)).toBeLessThan(390);
  const lines = panels.map((panel) => panel.locator('polyline'));
  const coordinates = await Promise.all(lines.map((line) => line.getAttribute('points')));
  for (const line of coordinates) expect(line?.split(' ')).toHaveLength(6);

  const oldest = points[1].first().locator('.progress-point-hitarea');
  await oldest.scrollIntoViewIfNeeded();
  const bounds = (await oldest.boundingBox())!;
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  if (hasTouch) await page.touchscreen.tap(centerX, centerY);
  else await page.mouse.click(centerX, centerY);
  for (const panelPoints of points) await expect(panelPoints.first()).toHaveAttribute('aria-pressed', 'true');

  const hidden = points[0].nth(4);
  await expect(hidden.locator('.progress-point-marker')).toHaveCount(0);
  await hidden.press('Space');
  await expect(hidden).toBeFocused();
  await expect(hidden.locator('.progress-point-hitarea')).toHaveCSS('stroke-width', '3px');
  for (const panelPoints of points) await expect(panelPoints.nth(4)).toHaveAttribute('aria-pressed', 'true');
  await verifyMarkers([0, 2, 4]);
  for (const [index, line] of lines.entries()) await expect(line).toHaveAttribute('points', coordinates[index]!);
  await expect(page.locator('.progress-selected .progress-sets')).toContainText('77,5 кг');

  await page.getByRole('button', { name: 'Следующее занятие' }).click();
  await verifyMarkers([0, 2, 5]);
  await page.getByRole('button', { name: 'Предыдущее занятие' }).click();
  await verifyMarkers([0, 2, 4]);
  await page.getByRole('button', { name: 'Открыть тренировку' }).click();
  await expect(page).toHaveURL(/sessions\/progress-1$/);
});

test('занятия с одной датой и временем доступны по отдельности с клавиатуры и по стрелкам', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await seedProgress(page, 3);
  await page.evaluate(() => {
    const state: DemoState = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
    for (const session of state.sessions) session.completedAt = state.sessions[0].completedAt;
    localStorage.setItem('reppy-demo-v0', JSON.stringify(state));
  });
  await page.reload();
  await progressSection(page).getByRole('button', { name: /Жим лёжа/ }).click();
  const chart = page.locator('.progress-chart');
  const points = chart.locator('svg').first().getByRole('button');
  const check = async (index: number) => {
    await expect(points.nth(index)).toHaveAttribute('aria-pressed', 'true');
    await expect(chart.locator('.progress-point-marker')).toHaveCount(2);
    await expect(chart.locator('.progress-sets')).toContainText(['80 кг', '77,5 кг', '75 кг'][index]);
  };
  for (const index of [0, 1, 2]) {
    await points.nth(index).press('Enter');
    await check(index);
  }
  for (const index of [1, 0]) {
    await chart.getByRole('button', { name: 'Предыдущее занятие' }).click();
    await check(index);
  }
  await chart.getByRole('button', { name: 'Следующее занятие' }).click();
  await check(1);
  await chart.getByRole('button', { name: 'Открыть тренировку' }).click();
  await expect(page).toHaveURL(/sessions\/progress-1$/);
});

test('прогресс встроен внизу профиля, упражнение открывается одним нажатием', async ({ page }) => {
  await seedProgress(page, 25);
  const section = progressSection(page);
  await expect(section.locator('.workout-row')).toHaveCount(1);
  expect(await section.evaluate((element) => element === element.parentElement?.lastElementChild)).toBe(true);
  await expect(section).toContainText('Было: 8 повторов · 77,5 кг');
  await expect(section).toContainText('Стало: 8 повторов · 80 кг');
  await expect(section).toContainText('+2,5 кг при тех же повторах');
  const backStyle = await page.locator('.back-button:visible').evaluate((element) => {
    const css = getComputedStyle(element);
    return [css.backgroundColor, css.color, css.borderRadius, css.minHeight];
  });
  await section.getByRole('button', { name: /Жим лёжа/ }).click();
  await expect(page.locator('svg:not(.progress-chart-secondary) g[role="button"]')).toHaveCount(25);
  await expect(page.locator('svg.progress-chart-secondary g[role="button"]')).toHaveCount(25);
  await expect(page.getByText('Всё время · 25 занятий')).toBeVisible();
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Таблица|График|30 дней|90 дней|Всего повторов/ })).toHaveCount(0);
  expect(await page.locator('.back-button:visible').evaluate((element) => {
    const css = getComputedStyle(element);
    return [css.backgroundColor, css.color, css.borderRadius, css.minHeight];
  })).toEqual(backStyle);
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(page).toHaveURL(/#\/trainer\/clients\/artem\/progress$/);
  await expect(section).toBeVisible();
});

test('график, клавиатура, соседние занятия и полная тренировка', async ({ page }) => {
  await seedProgress(page);
  await progressSection(page).getByRole('button', { name: /Жим лёжа/ }).click();
  await expect(page.locator('.progress-selected .progress-sets')).toContainText('80 кг');
  await page.getByRole('button', { name: 'Предыдущее занятие' }).click();
  await expect(page.locator('.progress-selected .progress-sets')).toContainText('77,5 кг');
  await page.getByRole('button', { name: 'Следующее занятие' }).click();
  await expect(page.locator('.progress-selected .progress-sets')).toContainText('80 кг');
  await page.locator('svg:not(.progress-chart-secondary) g[role="button"]').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.progress-selected .progress-sets')).toContainText('75 кг');
  await page.getByRole('button', { name: 'Открыть тренировку' }).click();
  await expect(page).toHaveURL(/sessions\/progress-2$/);
  await expect(page.getByText('Контрольный комментарий к тренировке')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Прогресс упражнения' })).toHaveCount(1);
  const resultProgressButton = page.locator('.result-exercises article').first().getByRole('button', { name: 'Прогресс упражнения' });
  expect(await resultProgressButton.evaluate((element) => element === element.parentElement?.lastElementChild)).toBe(true);
  expect(await resultProgressButton.evaluate((element) => {
    const css = getComputedStyle(element);
    return [css.marginTop, css.marginRight, css.marginBottom, css.marginLeft];
  })).toEqual(['14px', '18px', '18px', '18px']);
  await resultProgressButton.click();
  await expect(page.locator('.progress-chart')).toBeVisible();
});

test('прогресс доступен только у упражнений с завершёнными подходами', async ({ page }) => {
  await seedProgress(page);
  await page.goto('/#/trainer/assignments/assignment-artem-push-today');
  const plannedProgressButton = page.getByRole('button', { name: 'Прогресс упражнения' });
  await expect(plannedProgressButton).toHaveCount(1);
  expect(await plannedProgressButton.first().evaluate((element) => element === element.parentElement?.lastElementChild)).toBe(true);
  expect(await plannedProgressButton.first().evaluate((element) => {
    const css = getComputedStyle(element);
    return [css.marginTop, css.marginRight, css.marginBottom, css.marginLeft];
  })).toEqual(['14px', '18px', '18px', '18px']);
  await plannedProgressButton.first().click();
  await expect(page.locator('svg:not(.progress-chart-secondary) g[role="button"]')).toHaveCount(3);
  await page.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(page).toHaveURL(/assignments\/assignment-artem-push-today$/);
});

test('старые ссылки показывают всю историю, чужие и отсутствующие результаты не попадают в график', async ({ page }) => {
  await seedProgress(page, 25);
  await page.goto('/#/trainer/clients/artem/progress/bench-press?loadMode=external&measureType=reps&view=table&metric=sum&period=30&q=missing');
  await page.reload();
  await expect(page.locator('svg:not(.progress-chart-secondary) g[role="button"]')).toHaveCount(25);
  await expect(page.locator('.progress-selected .progress-sets')).toContainText('80 кг');
  await page.goto('/#/trainer/clients/maria/progress');
  await expect(progressSection(page).locator('.workout-row')).toHaveCount(0);
  await expect(progressSection(page).locator('.empty-state')).toBeVisible();
  await expect(progressSection(page)).toContainText('Пока нет прогресса');
  await page.goto('/#/trainer/clients/artem/progress/bench-press?loadMode=bodyweight');
  await expect(page.getByRole('heading', { name: 'Результаты не найдены', exact: true })).toBeVisible();
  await expect(page.locator('svg:visible')).toHaveCount(0);
  await page.goto('/#/trainer/clients/artem/progress');
  await expect(progressSection(page).locator('.workout-row')).toHaveCount(1);
});

test('результат нового занятия появляется в профиле и на графике', async ({ page }) => {
  await seedProgress(page, 0);
  await page.goto('/#/trainer/assignments/assignment-artem-push-today');
  const progressButtons = page.getByRole('button', { name: 'Прогресс упражнения' });
  await expect(progressButtons).toHaveCount(0);
  await page.getByRole('button', { name: 'Начать тренировку', exact: true }).click();
  await expect(page.getByRole('button', { name: /Завершить подход/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Завершить тренировку', exact: true }).click();
  await page.getByRole('dialog', { name: 'Завершение тренировки' }).getByRole('button', { name: 'Подтвердить завершение' }).click();
  await page.goto('/#/trainer/clients/artem/progress');
  await expect(progressSection(page)).not.toContainText('Первый результат');
  await expect(progressSection(page).locator('.progress-trend')).toHaveCount(0);
  await progressSection(page).getByRole('button', { name: /Жим лёжа/ }).click();
  await expect(page.locator('svg:not(.progress-chart-secondary) g[role="button"]')).toHaveCount(1);
  await expect(page.locator('svg:not(.progress-chart-secondary) .progress-point-hitarea')).toHaveAttribute('r', '22');
  await expect(page.getByText('Для динамики нужно ещё одно занятие.')).toBeVisible();
  await expect(page.locator('.progress-selected')).not.toContainText('Выполнено');
});

test('мобильный и широкий экран используют общие контролы без переполнения', async ({ page }) => {
  await seedProgress(page, 25);
  await page.setViewportSize({ width: 360, height: 800 });
  await progressSection(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/progress-profile-mobile.png', animations: 'disabled' });
  await progressSection(page).getByRole('button', { name: /Жим лёжа/ }).click();
  await expect(page.locator('.progress-chart')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/progress-mobile-chart.png', animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: 'test-results/progress-desktop-chart.png', animations: 'disabled' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('данные ученика под именем редактируются карандашом и сохраняются', async ({ page }) => {
  await seedProgress(page);
  await page.setViewportSize({ width: 360, height: 800 });
  const intro = page.locator('.student-profile-intro');
  await expect(intro.getByRole('button', { name: 'Редактировать данные ученика' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Данные и ограничения' })).toHaveCount(0);
  await intro.getByRole('button', { name: 'Редактировать данные ученика' }).click();
  await page.getByLabel('Рост, см').fill('181');
  await page.getByLabel('Вес, кг').fill('82.5');
  await page.getByLabel('Противопоказания и особенности', { exact: false }).fill('Беречь левое колено');
  await page.getByRole('button', { name: 'Сохранить данные' }).click();
  await expect(intro).toContainText('181 см · 82.5 кг');
  await expect(intro).toContainText('Ограничения: Беречь левое колено');
  await intro.getByRole('button', { name: 'Редактировать данные ученика' }).click();
  await page.getByLabel('Рост, см').fill('199');
  await intro.getByRole('button', { name: 'Редактировать данные ученика' }).click();
  await expect(page.getByLabel('Рост, см')).toHaveCount(0);
  await expect(intro.getByRole('button', { name: 'Редактировать данные ученика' })).toHaveAttribute('aria-expanded', 'false');
  await intro.getByRole('button', { name: 'Редактировать данные ученика' }).click();
  await expect(page.getByLabel('Рост, см')).toHaveValue('181');
  await expect(page.getByRole('button', { name: 'Сохранить данные' })).toHaveCSS('font-size', '14px');
  await expect(page.getByRole('button', { name: 'Отмена', exact: true })).toHaveCSS('font-size', '14px');
  await page.getByRole('button', { name: 'Отмена', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/profile-edit-buttons.png', animations: 'disabled' });
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.reload();
  await expect(intro).toContainText('Ограничения: Беречь левое колено');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/student-profile-intro.png', animations: 'disabled' });
});

test('несохранённое редактирование профиля восстанавливается после перезапуска WebView', async ({ page }) => {
  await seedProgress(page);
  await page.setViewportSize({ width: 360, height: 800 });
  const intro = page.locator('.student-profile-intro');
  await intro.getByRole('button', { name: 'Редактировать данные ученика' }).click();
  await page.getByLabel('Рост, см').fill('184');
  await page.getByLabel('Противопоказания и особенности', { exact: false }).fill('Не пропускать разминку');

  await page.reload();

  await expect(page.getByLabel('Рост, см')).toHaveValue('184');
  await expect(page.getByLabel('Противопоказания и особенности', { exact: false })).toHaveValue('Не пропускать разминку');
  await expect(page.getByRole('button', { name: 'Сохранить данные' })).toBeVisible();
});

test('при смене веса формат каждого подхода остаётся одинаковым', async ({ page }) => {
  await seedProgress(page);
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
    state.sessions[0].results[1].actualWeight = 82.5;
    localStorage.setItem('reppy-demo-v0', JSON.stringify(state));
  });
  await page.reload();
  const section = progressSection(page);
  await expect(section).toContainText('Стало: 7 повторов · 82,5 кг');
  await expect(section).toContainText('+5 кг, −1 повтор');
  await section.getByRole('button', { name: /Жим лёжа/ }).click();
  await expect(page.locator('.progress-selected .progress-set')).toHaveText(['1. 8 повторов · 80 кг', '2. 7 повторов · 82,5 кг']);
});

test('цвет текста различает динамику без дополнительных стрелок', async ({ page }) => {
  await seedProgress(page);
  const section = progressSection(page);
  await expect(section.locator('.progress-trend')).toHaveCount(0);
  await expect(section.locator('.progress-comparison-change')).toHaveCSS('color', 'rgb(183, 232, 90)');
  await expect(section).not.toContainText('Лучшие подходы');
  for (const scenario of [
    { weight: 77.5, reps: 8, trend: 'Без изменений', color: 'rgb(151, 157, 149)' },
    { weight: 70, reps: 6, trend: 'Спад', color: 'rgb(255, 106, 53)' },
    { weight: 85, reps: 5, trend: 'Смешанная динамика', color: 'rgb(151, 157, 149)' },
  ]) {
    await page.evaluate(({ weight, reps }) => {
      const state = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
      state.sessions[0].results[0].actualWeight = weight;
      state.sessions[0].results[0].actualReps = reps;
      state.sessions[0].results[1].actualWeight = weight;
      state.sessions[0].results[1].actualReps = reps - 1;
      localStorage.setItem('reppy-demo-v0', JSON.stringify(state));
    }, scenario);
    await page.reload();
    await expect(section.locator('.progress-trend')).toHaveCount(0);
    await expect(section.locator('.progress-comparison-change')).toHaveCSS('color', scenario.color);
  }
});

test('размер подписей кнопок одинаков на основных экранах и ширинах', async ({ page }) => {
  await seedProgress(page);
  for (const width of [320, 360, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of ['/trainer', '/trainer/calendar', '/trainer/clients', '/trainer/clients/artem', '/trainer/clients/maria/assign/new', '/trainer/assignments/assignment-artem-push-today/edit', '/trainer/assignments/assignment-artem-push-today', '/student', '/student']) {
      await page.goto('/#' + route);
      await expect(page.locator(`[data-route-view="${route}"] main:not([aria-busy="true"])`)).toBeVisible();
      const inconsistent = await page.locator('.primary-button, .wide-secondary, .back-button, .compact-primary, .list-primary-action, .danger-button, .details-edit-button, .section-heading button, .bottom-nav button small, .desktop-nav nav button, .add-exercise').evaluateAll((elements) => elements.filter((element) => element.getBoundingClientRect().width > 0 && getComputedStyle(element).fontSize !== '14px').map((element) => ({ text: element.textContent, size: getComputedStyle(element).fontSize })));
      expect(inconsistent, `${width}px ${route}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}px ${route}`).toBe(true);
    }
  }
});

for (const [count, gains] of [[8, 0], [15, 4], [2, 0]]) {
  test(`главная показывает до шести из ${count} упражнений, улучшения первыми (${gains})`, async ({ page }) => {
    const state = createInitialState();
    state.loggedIn = true;
    state.role = 'student';
    const assignment = state.assignments.find((item) => item.id === 'assignment-artem-push-today')!;
    const exercises = Array.from({ length: count }, (_, index) => ({
      ...assignment.workoutSnapshot.exercises[0],
      id: `instance-${index}`,
      exerciseId: `definition-${index}`,
      name: `Упражнение ${index + 1}`,
      plannedSets: [{ targetWeight: 20, targetReps: 8 }],
    }));
    const workout = { ...assignment.workoutSnapshot, exercises };
    const latest = createWorkoutSession(assignment, workout, 'student');
    latest.completedAt = new Date(Date.now() - 3600_000).toISOString();
    latest.results = latest.results.map((set, index) => ({ ...set, completed: true, actualWeight: index >= count - gains ? 25 : 20 }));
    state.sessions = [latest];
    if (gains) {
      const previous = createWorkoutSession(assignment, workout, 'student');
      previous.completedAt = new Date(Date.now() - 86_400_000).toISOString();
      previous.results = previous.results.map((set) => ({ ...set, completed: true }));
      state.sessions.push(previous);
    }
    await page.addInitScript((value) => localStorage.setItem('reppy-demo-v0', JSON.stringify(value)), state);
    await page.goto('/#/student');
    const section = progressSection(page);
    const tiles = section.locator('.progress-tile');
    await expect(tiles).toHaveCount(Math.min(6, count));
    await expect(section.getByRole('heading', { name: 'Последний прогресс' })).toBeVisible();
    const heights = await tiles.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
    // Grid geometry can differ by a fraction of a CSS pixel between rows.
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(0.1);
    const expected = [...exercises.slice(count - gains), ...exercises.slice(0, count - gains)].slice(0, 6);
    await expect(tiles.locator('strong')).toHaveText(expected.map((exercise) => exercise.name));
    await section.getByRole('button', { name: 'Все упражнения' }).click();
    await expect(progressSection(page).locator('.workout-row')).toHaveCount(count);
    await expect(page.getByRole('combobox', { name: 'Мышечная группа' })).toBeVisible();
    await page.getByRole('searchbox', { name: 'Поиск в прогрессе' }).fill(`Упражнение ${count}`);
    await expect(progressSection(page).locator('.workout-row')).toHaveCount(1);
    await progressSection(page).locator('.workout-row').click();
    await expect(page.locator('.progress-chart')).toBeVisible();
  });
}


test('помесячная шкала разделяет соседние месяцы и сохраняет фактическое время', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await seedProgress(page, 3);
  await page.evaluate(() => {
    const state: DemoState = JSON.parse(localStorage.getItem('reppy-demo-v0')!);
    const dates = ['2026-12-05T10:20:00Z', '2026-11-30T18:45:00Z', '2026-01-28T12:00:00Z'];
    state.sessions.forEach((session, index) => { session.completedAt = dates[index]; });
    localStorage.setItem('reppy-demo-v0', JSON.stringify(state));
  });
  await page.reload();
  await progressSection(page).getByRole('button', { name: /Жим лёжа/ }).click();
  const chart = page.locator('.progress-chart');
  const panels = chart.locator('svg[role="group"]');
  await expect(panels).toHaveCount(2);
  for (const panel of await panels.all()) {
    await expect(panel.locator('.progress-point-marker')).toHaveCount(3);
    const [jan, nov, dec] = await panel.locator('.progress-point-hitarea').evaluateAll(nodes => nodes.map(node => Number(node.getAttribute('cx'))));
    expect((dec - nov) / (dec - jan)).toBeCloseTo(30 / 334, 5);
    await expect(panel.getByRole('button').nth(1)).toHaveAccessibleName(/30\.11\.2026 · Завершено\sв\s21:45/);
  }
  await chart.getByRole('button', { name: 'Предыдущее занятие' }).click();
  await expect(chart.locator('.progress-selected-date')).toHaveText('30.11.2026 · Завершено в 21:45');
});

test('monthly progress shows the exact selected workout date and time', async ({ page }) => {
  await seedProgress(page, 27);
  await progressSection(page).getByRole('button', { name: /Жим лёжа/ }).click();
  await expect(page.getByText('По месяцам · последнее занятие месяца')).toBeVisible();
  const date = page.locator('.progress-selected-date');
  await expect(date).toHaveText(/\d{2}\.\d{2}\.\d{4} · Завершено\sв\s\d{2}:\d{2}/);
  const latest = await date.textContent();
  await page.getByRole('button', { name: 'Предыдущее занятие' }).click();
  await expect(date).not.toHaveText(latest!);
});
