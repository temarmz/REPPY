begin;
select plan(10);

insert into auth.users (id) values
  ('1a000000-0000-4000-8000-000000000001'),
  ('1a000000-0000-4000-8000-000000000002');
insert into public.profiles (id, role, display_name) values
  ('1a000000-0000-4000-8000-000000000001', 'trainer', 'Trainer');
create temporary table issued (payload jsonb);
grant select, insert, update on issued to authenticated;
grant select on issued to anon, service_role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '1a000000-0000-4000-8000-000000000001', true);
insert into issued select public.create_student_with_invitation('Student');
select ok((select (payload->>'expiresAt')::timestamptz between now() + interval '48 hours'
  and clock_timestamp() + interval '48 hours' from issued), 'the issued invitation expires in 48 hours');
reset role;

update public.student_invitations set expires_at = clock_timestamp() - interval '1 minute'
where id = (select (payload->>'invitationId')::uuid from issued);
set local role service_role;
select throws_ok($$select public.accept_student_invitation_from_telegram(
  (select payload->>'token' from issued), '1a000000-0000-4000-8000-000000000002', 550002, 550002, null, 'Student')$$,
  'P0002', 'Invitation is not available: expired', 'an expired link cannot activate a new Telegram account');
reset role;
select ok(not exists (select 1 from public.profiles where id = '1a000000-0000-4000-8000-000000000002')
  and not exists (select 1 from public.telegram_accounts where telegram_user_id = 550002),
  'the failed acceptance left no student profile or Telegram link');

set local role authenticated;
update issued set payload = public.create_student_invitation((payload->>'relationshipId')::uuid);
reset role;
set local role anon;
select is((select public.get_student_invitation_preview(payload->>'token')->>'studentName' from issued),
  'Student', 'the replacement link previews the same student');
reset role;
set local role service_role;
select lives_ok($$select public.accept_student_invitation_from_telegram(
  (select payload->>'token' from issued), '1a000000-0000-4000-8000-000000000002', 550002, 550002, null, 'Student')$$,
  'the verified Telegram student activates the replacement link');
select lives_ok($$select public.accept_existing_student_invitation_from_telegram(
  (select payload->>'token' from issued), 550002)$$, 'the same Telegram student can retry after a lost response');
reset role;
set local role anon;
select throws_ok($$select public.get_student_invitation_preview((select payload->>'token' from issued))$$,
  'P0002', 'Invitation is not available: used', 'a consumed link is no longer public');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '1a000000-0000-4000-8000-000000000001', true);
insert into public.assignments (id, relationship_id, scheduled_for, scheduled_time, workout_snapshot)
select '4a000000-0000-4000-8000-000000000001', (payload->>'relationshipId')::uuid, current_date, '18:00',
  '{"name":"Workout","exercises":[{"id":"5a000000-0000-4000-8000-000000000001","exerciseId":"00000000-0000-4000-8000-000000000001","plannedSets":[{"targetReps":8,"targetWeight":20}]}]}'
from issued;

select set_config('request.jwt.claim.sub', '1a000000-0000-4000-8000-000000000002', true);
select public.start_workout_session_with_id('4a000000-0000-4000-8000-000000000001', '6a000000-0000-4000-8000-000000000001');
select public.save_session_progress('6a000000-0000-4000-8000-000000000001', 1,
  (select workout_snapshot from public.workout_sessions where id = '6a000000-0000-4000-8000-000000000001'),
  '[{"exerciseInstanceId":"5a000000-0000-4000-8000-000000000001","setNumber":1,"actualReps":10,"actualWeight":25,"completed":true}]');
select public.complete_workout_session('6a000000-0000-4000-8000-000000000001');
select public.complete_workout_session('6a000000-0000-4000-8000-000000000001');

select set_config('request.jwt.claim.sub', '1a000000-0000-4000-8000-000000000001', true);
select ok((select s.completed_at is not null and r.completed and r.actual_reps = 10 and r.actual_weight = 25
  from public.workout_sessions s join public.set_results r on r.session_id = s.id
  where s.id = '6a000000-0000-4000-8000-000000000001'), 'trainer sees completion and actual results');
select is((select count(*) from public.subscription_entries
  where session_id = '6a000000-0000-4000-8000-000000000001' and kind = 'session-charge'),
  1::bigint, 'completion retry charged one lesson');
reset role;
select is((select count(*) from public.telegram_notification_outbox
  where kind = 'workout-completed' and recipient_profile_id = '1a000000-0000-4000-8000-000000000001'),
  1::bigint, 'completion retry queued one notification for the trainer');

select * from finish();
rollback;
