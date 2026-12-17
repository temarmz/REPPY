begin;
select plan(11);

select ok(not has_function_privilege('anon', 'public.register_phone_trainer(text)', 'execute'), 'anonymous cannot register');
select ok(not has_function_privilege('authenticated', 'private.attach_student_invitation(text,uuid)', 'execute'), 'cannot choose another profile');

insert into auth.users (id, phone, phone_confirmed_at)
select ('16000000-0000-4000-8000-00000000000' || n)::uuid, '1555010010' || n,
  case when n <> 4 then now() end from generate_series(1,4) n;

set local role authenticated;
select set_config('request.jwt.claim.sub', '16000000-0000-4000-8000-000000000004', true);
select throws_ok($$select public.register_phone_trainer('No OTP')$$, '42501', 'Phone confirmation required', 'unverified phone denied');
select set_config('request.jwt.claim.sub', '16000000-0000-4000-8000-000000000001', true);
select is((public.register_phone_trainer('  First  ')).display_name, 'First', 'creates trainer');
select is((public.register_phone_trainer('Retry')).display_name, 'First', 'retry keeps original name');
select set_config('request.jwt.claim.sub', '16000000-0000-4000-8000-000000000002', true);
select is((public.register_phone_trainer('Second')).role::text, 'trainer', 'second trainer');
reset role;

insert into public.students (id, created_by, name)
select ('26000000-0000-4000-8000-00000000000' || n)::uuid,
  ('16000000-0000-4000-8000-00000000000' || n)::uuid, 'SMS Student'
from generate_series(1,2) n;
insert into public.trainer_student_relationships (trainer_id, student_id, status)
select created_by, id, 'invited' from public.students where id::text like '26000000-0000-4000-8000-00000000000_';
insert into public.student_invitations (relationship_id, token_hash, expires_at)
select id, extensions.digest(repeat(right(trainer_id::text,1),43),'sha256'), now() + interval '1 day'
from public.trainer_student_relationships where student_id::text like '26000000-0000-4000-8000-00000000000_';

set local role authenticated;
select set_config('request.jwt.claim.sub', '16000000-0000-4000-8000-000000000004', true);
select throws_ok($$select public.accept_student_invitation(repeat('1',43))$$, '42501', 'Phone confirmation required', 'unverified phone cannot claim invitation');
select set_config('request.jwt.claim.sub', '16000000-0000-4000-8000-000000000003', true);
select is((public.accept_student_invitation(repeat('1',43))).status::text, 'active', 'first invitation');
select is((public.accept_student_invitation(repeat('2',43))).student_id::text, '26000000-0000-4000-8000-000000000001', 'second trainer uses original student');
select is((public.accept_student_invitation(repeat('2',43))).status::text, 'active', 'retry after lost response');
select throws_ok($$select public.register_phone_trainer('Switch')$$, '42501', 'Account is not a trainer', 'cannot change role');
reset role;
select * from finish();
rollback;
