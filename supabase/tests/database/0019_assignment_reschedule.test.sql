begin;
select plan(20);

insert into auth.users (id) values
  ('19000000-0000-4000-8000-000000000001'),
  ('19000000-0000-4000-8000-000000000002'),
  ('19000000-0000-4000-8000-000000000003');
insert into public.profiles (id, role, display_name) values
  ('19000000-0000-4000-8000-000000000001', 'trainer', 'Trainer'),
  ('19000000-0000-4000-8000-000000000002', 'student', 'Student'),
  ('19000000-0000-4000-8000-000000000003', 'student', 'Other student');
insert into public.students (id, account_id, created_by, name) values
  ('29000000-0000-4000-8000-000000000001', '19000000-0000-4000-8000-000000000002',
   '19000000-0000-4000-8000-000000000001', 'Student');
insert into public.trainer_student_relationships (id, trainer_id, student_id, status, timezone) values
  ('39000000-0000-4000-8000-000000000001', '19000000-0000-4000-8000-000000000001',
   '29000000-0000-4000-8000-000000000001', 'active', 'Pacific/Honolulu');
insert into public.assignments (id, relationship_id, scheduled_for, scheduled_time, timezone, workout_snapshot)
select id, '39000000-0000-4000-8000-000000000001', current_date + 3, '18:00', zone,
  '{"name":"Workout","exercises":[{"id":"59000000-0000-4000-8000-000000000001","exerciseId":"00000000-0000-4000-8000-000000000001","plannedSets":[]}]}'
from (values
  ('49000000-0000-4000-8000-000000000001'::uuid, 'Pacific/Kiritimati'),
  ('49000000-0000-4000-8000-000000000002'::uuid, null),
  ('49000000-0000-4000-8000-000000000003'::uuid, null)
) as inputs(id, zone);

select ok(not has_function_privilege('anon', 'public.request_assignment_reschedule(uuid,date,time,bigint)', 'execute'),
  'anonymous requests are disabled');

set local role authenticated;
select set_config('request.jwt.claim.sub', '19000000-0000-4000-8000-000000000001', true);
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', current_date + 3, '20:00', 1)$$,
  '42501', 'Only the assigned student can request rescheduling', 'trainer cannot request on behalf of the student');
update public.assignments set scheduled_time = '19:00' where id = '49000000-0000-4000-8000-000000000001';
update public.assignments set format = 'online', scheduled_time = null where id = '49000000-0000-4000-8000-000000000003';

select set_config('request.jwt.claim.sub', '19000000-0000-4000-8000-000000000003', true);
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', current_date + 3, '20:00', 1)$$,
  '42501', 'Only the assigned student can request rescheduling', 'an unrelated student cannot see revision conflicts');

select set_config('request.jwt.claim.sub', '19000000-0000-4000-8000-000000000002', true);
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', current_date + 3, '20:00', 1)$$,
  'PT409', 'Assignment revision conflict', 'a trainer edit invalidates an open form');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000003', current_date + 3, '20:00', 2)$$,
  'PT409', 'Assignment is not available for rescheduling', 'online assignments have no time');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000004', current_date + 3, '20:00', 1)$$,
  'PT409', 'Assignment is not available for rescheduling', 'a deleted assignment invalidates an open form');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', current_date + 3, '19:00', 2)$$,
  '22023', 'Requested date or time must change', 'requests cannot repeat the original time');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', null, '19:00', 2)$$,
  '22023', 'Requested date and time are invalid', 'date is required');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', current_date + 4, null, 2)$$,
  '22023', 'Requested date and time are invalid', 'time is required');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', current_date + 4, '24:00', 2)$$,
  '22023', 'Requested date and time are invalid', '24:00 is outside the selected day');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001',
  ((now() at time zone 'UTC') + interval '1 hour')::date, date_trunc('minute', (now() at time zone 'UTC') + interval '1 hour')::time, 2)$$,
  '22023', 'Requested date and time are in the past', 'the assignment timezone takes precedence over the relationship');

select is((select revision from public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001',
  current_date + 3, '20:00', 2)), 3::bigint, 'changing only the time returns the updated revision');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', current_date + 3, '20:00', 2)$$,
  'PT409', 'Assignment revision conflict', 'a lost response cannot cause another notification');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', current_date + 3, '21:00')$$,
  'PT409', 'Assignment is not available for rescheduling', 'even a legacy client cannot replace a pending request');
reset role;
select is((select count(*) from public.telegram_notification_outbox
  where kind = 'assignment-reschedule-requested' and actor_profile_id = '19000000-0000-4000-8000-000000000002'),
  1::bigint, 'only one request notification was queued');

set local role authenticated;
select set_config('request.jwt.claim.sub', '19000000-0000-4000-8000-000000000001', true);
select ok((select scheduled_time = '19:00' and reschedule_scheduled_time = '20:00' and reschedule_requested_at is not null
  from public.assignments where id = '49000000-0000-4000-8000-000000000001'), 'trainer sees the proposal and unchanged schedule');
update public.assignments set reschedule_scheduled_for = null, reschedule_scheduled_time = null, reschedule_requested_at = null
where id = '49000000-0000-4000-8000-000000000001' and revision = 3;

select set_config('request.jwt.claim.sub', '19000000-0000-4000-8000-000000000002', true);
select lives_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000001', current_date + 4, '19:00', 4)$$,
  'after a decision the student can change just the date');
select lives_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000002',
  ((now() at time zone 'UTC') - interval '1 hour')::date, date_trunc('minute', (now() at time zone 'UTC') - interval '1 hour')::time)$$,
  'without an assignment timezone the three-argument call uses the relationship timezone');

reset role;
update public.assignments set format = 'in-person', scheduled_time = '18:00', status = 'cancelled'
where id = '49000000-0000-4000-8000-000000000003';
set local role authenticated;
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000003', current_date + 4, '20:00', 3)$$,
  'PT409', 'Assignment is not available for rescheduling', 'a cancelled assignment cannot be rescheduled');
reset role;
update public.assignments set status = 'assigned' where id = '49000000-0000-4000-8000-000000000003';
set local role authenticated;
select public.start_workout_session('49000000-0000-4000-8000-000000000003');
select throws_ok($$select public.request_assignment_reschedule('49000000-0000-4000-8000-000000000003', current_date + 4, '20:00', 4)$$,
  'PT409', 'Assignment is not available for rescheduling', 'starting a session blocks an otherwise current request');

select * from finish();
rollback;
