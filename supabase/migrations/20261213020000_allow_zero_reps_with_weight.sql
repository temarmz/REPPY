-- A trainer may leave reps or duration at zero while keeping a planned weight.
-- Both publication and session start use this validator.
create or replace function private.assert_published_workout(p_snapshot jsonb, p_trainer_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  exercise jsonb;
  planned_set jsonb;
  seen_ids uuid[] := '{}';
  instance_id uuid;
begin
  if jsonb_typeof(p_snapshot) is distinct from 'object'
    or nullif(btrim(p_snapshot ->> 'name'), '') is null
    or jsonb_typeof(p_snapshot -> 'exercises') is distinct from 'array' then
    raise exception 'Добавь название и упражнения тренировки.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_snapshot -> 'exercises') = 0 then
    raise exception 'Добавь хотя бы одно упражнение.' using errcode = '22023';
  end if;
  for exercise in select value from jsonb_array_elements(p_snapshot -> 'exercises') loop
    instance_id := private.try_uuid(exercise ->> 'id');
    if instance_id is null or instance_id = any(seen_ids)
      or private.try_uuid(exercise ->> 'exerciseId') is null
      or jsonb_typeof(exercise -> 'plannedSets') is distinct from 'array' then
      raise exception 'Проверь упражнения тренировки.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.exercise_definitions d
      where d.id = private.try_uuid(exercise ->> 'exerciseId') and (d.owner_id is null or d.owner_id = p_trainer_id)) then
      raise exception 'Workout contains an unavailable exercise' using errcode = '22023';
    end if;
    seen_ids := array_append(seen_ids, instance_id);
    for planned_set in select value from jsonb_array_elements(exercise -> 'plannedSets') loop
      if jsonb_typeof(planned_set -> 'targetReps') is distinct from 'number'
        or jsonb_typeof(planned_set -> 'targetWeight') is distinct from 'number' then
        raise exception 'Заполни повторы и вес подходов.' using errcode = '22023';
      end if;
      if (planned_set ->> 'targetReps')::numeric < 0
        or trunc((planned_set ->> 'targetReps')::numeric) <> (planned_set ->> 'targetReps')::numeric
        or (planned_set ->> 'targetWeight')::numeric < 0 then
        raise exception 'Количество должно быть целым. Количество и вес не могут быть отрицательными.' using errcode = '22023';
      end if;
    end loop;
  end loop;
  return;
end;
$$;
