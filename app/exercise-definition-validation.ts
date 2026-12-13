import type { ExerciseDefinition } from './reppy-data.ts';

export function availableExerciseDefinitions(system: ExerciseDefinition[], custom: ExerciseDefinition[]) {
  const key = (item: ExerciseDefinition) => JSON.stringify([
    item.name.trim().toLocaleLowerCase('ru-RU'), item.primaryMuscle ?? item.muscleGroups?.[0],
  ]);
  const personal = new Set(custom.map(key));
  return [...custom, ...system.filter(item => !personal.has(key(item)))];
}

export type DefinitionInput = {
  id?: string;
  name: string;
  equipment: string;
  muscleGroups: readonly string[];
};

export function exerciseDefinitionIssue(input: DefinitionInput, definitions: readonly { id: string; name: string }[]): { field: keyof DefinitionInput; message: string } | undefined {
  const name = input.name.trim();
  if (Array.from(name).length < 2 || Array.from(name).length > 160) return { field: 'name', message: 'Укажи название длиной от 2 до 160 символов.' };
  const equipmentLength = Array.from(input.equipment.trim()).length;
  if (equipmentLength > 0 && (equipmentLength < 2 || equipmentLength > 100)) return { field: 'equipment', message: 'Укажи оборудование длиной от 2 до 100 символов или оставь поле пустым.' };
  if (!input.muscleGroups.length) return { field: 'muscleGroups', message: 'Выбери хотя бы одну группу мышц.' };
  if (definitions.some(item => item.id !== input.id && item.name.trim().toLocaleLowerCase('ru-RU') === name.toLocaleLowerCase('ru-RU'))) return { field: 'name', message: 'Упражнение с таким названием уже есть.' };
  return undefined;
}

export function exerciseDefinitionError(input: DefinitionInput, definitions: readonly { id: string; name: string }[]) {
  return exerciseDefinitionIssue(input, definitions)?.message;
}
