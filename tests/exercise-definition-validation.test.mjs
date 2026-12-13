import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { availableExerciseDefinitions, exerciseDefinitionError } from '../app/exercise-definition-validation.ts';

test('личное упражнение скрывает системное с тем же названием и основной группой только на время совпадения', () => {
  const personal = { id: crypto.randomUUID(), name: 'Пуловер', muscleGroups: ['Спина'], equipment: 'Кроссовер' };
  const duplicate = { id: 'pullover', name: ' ПУЛОВЕР ', primaryMuscle: 'Спина', equipment: 'Гантель' };
  const other = { ...duplicate, id: 'chest', primaryMuscle: 'Грудь' };
  assert.deepEqual(availableExerciseDefinitions([duplicate, other], [personal]), [personal, other]);
  assert.equal(exerciseDefinitionError(personal, availableExerciseDefinitions([duplicate], [personal])), undefined);
  assert.deepEqual(availableExerciseDefinitions([duplicate], []), [duplicate]);
});

const cases = JSON.parse(readFileSync(new URL('../ios/REPPYTests/Fixtures/DefinitionValidation.json', import.meta.url)));
for (const entry of cases) test(`shared definition validation: ${entry.title}`, () => {
  assert.equal(exerciseDefinitionError({ ...entry.definition, muscleGroups: entry.definition.muscle_groups }, entry.definitions) ?? null, entry.error);
});

test('серверные границы считаются по кодовым точкам, включая сочетания и эмодзи', () => {
  const definition = { name: 'я'.repeat(157) + 'е\u0308💪', muscleGroups: ['Спина'], equipment: 'я'.repeat(99) + '💪' };
  assert.equal(exerciseDefinitionError(definition, []), undefined);
  assert.match(exerciseDefinitionError({ ...definition, name: definition.name + 'я' }, []), /160/);
  assert.match(exerciseDefinitionError({ ...definition, equipment: definition.equipment + 'я' }, []), /100/);
});
