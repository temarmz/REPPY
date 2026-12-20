-- Supplement the trainer's 119 exercises. A conflicting ID or slug must fail
-- the migration rather than reassign an existing exercise or workout history.
insert into public.exercise_definitions
  (id, slug, name, primary_muscle, muscle_groups, equipment, measure_type, load_mode)
values
  ('00000000-0000-4000-8000-000000001120', 'bird-dog', 'Птица-собака', 'Кор', array['Кор', 'Ягодицы', 'Спина'], 'Свой вес', 'reps', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001121', 'plank-shoulder-taps', 'Касания плеч в планке', 'Кор', array['Кор', 'Плечи'], 'Свой вес', 'reps', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001122', 'mountain-climber', 'Скалолаз', 'Кор', array['Кор', 'Квадрицепс'], 'Свой вес', 'duration', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001123', 'hollow-body-hold', 'Удержание «лодочки» на спине', 'Кор', array['Кор'], 'Свой вес', 'duration', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001124', 'bicycle-crunch', 'Скручивания «велосипед»', 'Кор', array['Кор'], 'Свой вес', 'reps', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001125', 'wall-sit', 'Стульчик у стены', 'Квадрицепс', array['Квадрицепс', 'Ягодицы'], 'Свой вес', 'duration', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001126', 'bodyweight-squat', 'Приседания без отягощения', 'Квадрицепс', array['Квадрицепс', 'Ягодицы'], 'Свой вес', 'reps', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001127', 'lateral-lunge', 'Боковые выпады', 'Квадрицепс', array['Квадрицепс', 'Ягодицы'], 'Свой вес', 'reps', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001128', 'single-leg-glute-bridge', 'Ягодичный мост на одной ноге', 'Ягодицы', array['Ягодицы', 'Задняя поверхность бедра'], 'Свой вес', 'reps', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001129', 'frog-pump', 'Ягодичный мост «лягушка»', 'Ягодицы', array['Ягодицы'], 'Свой вес', 'reps', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001130', 'kneeling-push-up', 'Отжимания с колен', 'Грудь', array['Грудь', 'Трицепс', 'Плечи'], 'Свой вес', 'reps', 'bodyweight'),
  ('00000000-0000-4000-8000-000000001131', 'pike-push-up', 'Отжимания уголком', 'Плечи', array['Плечи', 'Трицепс'], 'Свой вес', 'reps', 'bodyweight');
