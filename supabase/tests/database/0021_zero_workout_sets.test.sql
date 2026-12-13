begin;
select plan(12);

insert into auth.users (id) values
  ('10000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000002');
insert into public.profiles (id, role, display_name) values
  ('10000000-0000-4000-8000-000000000001', 'trainer', 'Trainer'),
  ('10000000-0000-4000-8000-000000000002', 'student', 'Student');
insert into public.students (id, account_id, created_by, name) values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002',
   '10000000-0000-4000-8000-000000000001', 'Student');
insert into public.trainer_student_relationships (id, trainer_id, student_id, status) values
  ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001', 'active');

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
insert into public.assignments (id, relationship_id, scheduled_for, scheduled_time, workout_snapshot) values
  ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', current_date, '10:00',
   '{"name":"Weight only","exercises":[{"id":"50000000-0000-4000-8000-000000000001","exerciseId":"00000000-0000-4000-8000-000000000001","plannedSets":[{"targetReps":0,"targetWeight":12.5}]}]}'),
  ('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', current_date, '11:00',
   '{"name":"No sets","exercises":[{"id":"50000000-0000-4000-8000-000000000002","exerciseId":"00000000-0000-4000-8000-000000000001","plannedSets":[]}]}');

select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
select public.start_workout_session_with_id('40000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001');
select public.complete_workout_session('60000000-0000-4000-8000-000000000001', true);
select ok((select actual_reps = 0 and actual_weight = 12.5 and not completed
  from public.set_results where session_id = '60000000-0000-4000-8000-000000000001'),
  'zero reps preserve the weight without contributing a completed set');

select public.start_workout_session_with_id('40000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000002');
select is((select count(*) from public.set_results where session_id = '60000000-0000-4000-8000-000000000002'),
  0::bigint, 'an exercise without sets starts without placeholder results');
select public.save_session_progress('60000000-0000-4000-8000-000000000002', 1,
  '{"name":"No sets","exercises":[{"id":"50000000-0000-4000-8000-000000000002","exerciseId":"00000000-0000-4000-8000-000000000001","plannedSets":[{"targetReps":8,"targetWeight":10}]}]}',
  '[{"exerciseInstanceId":"50000000-0000-4000-8000-000000000002","setNumber":1,"actualReps":8,"actualWeight":10,"completed":false}]');
select is((select actual_reps from public.set_results where session_id = '60000000-0000-4000-8000-000000000002'),
  8, 'student can add the first set');
select throws_ok($$select public.save_session_progress('60000000-0000-4000-8000-000000000002', 2,
  (select workout_snapshot from public.assignments where id = '40000000-0000-4000-8000-000000000002'),
  '[{"exerciseInstanceId":"50000000-0000-4000-8000-000000000002","setNumber":1,"actualReps":8,"actualWeight":10,"completed":false}]')$$,
  '22023', 'Set results must cover every planned set exactly once', 'deletion rejects a leftover result');
select is((select actual_reps from public.set_results where session_id = '60000000-0000-4000-8000-000000000002'),
  8, 'a failed deletion retains the previous result');
select public.save_session_progress('60000000-0000-4000-8000-000000000002', 2,
  (select workout_snapshot from public.assignments where id = '40000000-0000-4000-8000-000000000002'), '[]');
select throws_ok($$select public.save_session_progress('60000000-0000-4000-8000-000000000002', 2,
  (select workout_snapshot from public.assignments where id = '40000000-0000-4000-8000-000000000002'), '[]')$$,
  'PT409', 'Session revision conflict', 'deleting the last set increments the revision');

select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select is((select workout_snapshot #> '{exercises,0,plannedSets}'
  from public.start_workout_session('40000000-0000-4000-8000-000000000002')),
  '[]'::jsonb, 'trainer joins the same session and sees the exercise without sets');
select is((select count(*) from public.set_results where session_id = '60000000-0000-4000-8000-000000000002'),
  0::bigint, 'joining does not recreate deleted results');
select is((select status::text from public.complete_workout_session('60000000-0000-4000-8000-000000000002', true)),
  'completed', 'trainer can complete a session without any sets');
select public.complete_workout_session('60000000-0000-4000-8000-000000000002', true);
select is((select count(*) from public.subscription_entries
  where session_id = '60000000-0000-4000-8000-000000000002' and kind = 'session-charge'),
  1::bigint, 'completion retry charges once');

select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
select is((select workout_snapshot #> '{exercises,0,plannedSets}' from public.workout_sessions
  where id = '60000000-0000-4000-8000-000000000002' and status = 'completed'),
  '[]'::jsonb, 'student reopens a completed snapshot with zero sets');
select is((select count(*) from public.set_results where session_id = '60000000-0000-4000-8000-000000000002'),
  0::bigint, 'completion does not invent a result');

select * from finish();
rollback;
