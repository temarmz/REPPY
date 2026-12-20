begin;

select plan(12);

select is(
  (select count(*)::integer from public.exercise_definitions
   where id between '00000000-0000-4000-8000-000000001120' and '00000000-0000-4000-8000-000000001131'
     and owner_id is null and archived_at is null and equipment = 'Свой вес' and load_mode = 'bodyweight'
     and primary_muscle = muscle_groups[1]
     and measure_type::text = case when slug in ('mountain-climber', 'hollow-body-hold', 'wall-sit')
       then 'duration' else 'reps' end),
  12,
  'bodyweight additions use the correct tracking mode and primary muscle'
);

select is(
  (select count(*)::integer from public.exercise_definitions
   where owner_id is null and archived_at is null and measure_type = 'duration'
     and slug in ('mountain-climber', 'hollow-body-hold', 'wall-sit')),
  3,
  'all three timed exercises are selectable'
);

select is(
  (select count(*)::integer from public.exercise_definitions where owner_id is null and archived_at is null),
  131,
  'system exercise library contains the complete active set'
);

select is(
  (select count(distinct slug)::integer from public.exercise_definitions where owner_id is null and archived_at is null),
  131,
  'system exercise slugs are unique'
);

select is(
  (select count(distinct lower(btrim(name)))::integer
   from public.exercise_definitions where owner_id is null and archived_at is null),
  131,
  'active system exercise names are unique after trimming and case folding'
);

-- A snapshot may reference an old ID even when there are no set_results.
select is(
  (
    select count(*)::integer
    from generate_series(1, 92) as legacy(n)
    join public.exercise_definitions d
      on d.id = ('00000000-0000-4000-8000-' || lpad(legacy.n::text, 12, '0'))::uuid
    where d.owner_id is null
  ),
  92,
  'all original system exercise IDs remain available to historical workouts'
);

select is(
  (select name from public.exercise_definitions
   where id = '00000000-0000-4000-8000-000000000001' and slug = 'bench-press'
     and owner_id is null and archived_at is null),
  'Жим штанги лежа',
  'renaming the bench press preserves its ID and slug'
);

select ok(
  exists (
    select 1 from public.exercise_definitions
    where owner_id is null and archived_at is null and name = 'Жим штанги лежа'
      and primary_muscle = 'Грудь' and muscle_groups @> array['Грудь']
  ),
  'the renamed bench press appears in the active chest exercise list'
);

select ok(
  exists (
    select 1 from public.exercise_definitions
    where id = '00000000-0000-4000-8000-000000000026' and slug = 'plank'
      and owner_id is null and archived_at is not null
  ),
  'the former plank is archived under its original ID and slug'
);

select ok(
  not exists (
    select 1 from public.exercise_definitions d
    where d.owner_id is null and d.archived_at is null
      and (
        not (d.muscle_groups @> array[d.primary_muscle])
        or cardinality(d.muscle_groups) <> (select count(distinct muscle) from unnest(d.muscle_groups) as g(muscle))
      )
  ),
  'active muscle groups include the primary muscle and contain no duplicates'
);

select is(
  (select count(*)::integer from public.exercise_definitions
   where owner_id is null and archived_at is null and primary_muscle = 'Икры'),
  2,
  'the active library has two calf exercises'
);

select is(
  (
    select count(*)::integer
    from (
      select primary_muscle
      from public.exercise_definitions
      where owner_id is null and archived_at is null and primary_muscle <> 'Икры'
      group by primary_muscle
      having count(*) >= 3
    ) covered_groups
  ),
  9,
  'each of the other nine primary muscle groups has at least three active exercises'
);

select * from finish();
rollback;
