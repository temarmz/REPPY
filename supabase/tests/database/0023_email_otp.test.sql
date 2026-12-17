begin;
select plan(18);

select ok(not has_function_privilege('anon','public.register_email_trainer(text)','execute')
  and not has_function_privilege('anon','public.accept_student_invitation(text,text)','execute')
  and not has_function_privilege('authenticated','private.claim_student_invitation(text,text,boolean)','execute'),
  'anonymous and direct identity selection blocked');

insert into auth.users (id,email,email_confirmed_at)
select ('1c000000-0000-4000-8000-00000000000' || n)::uuid,
  case when n=5 then 'telegram-123@users.reppy.invalid' else 'otp-' || n || '@example.test' end,
  case when n<>4 then now() end from generate_series(1,6) n;
select is((select count(*)::int from public.profiles where id::text like '1c000000-0000-4000-8000-00000000000_'),
  0, 'auth alone creates no role');

set local role authenticated;
select set_config('request.jwt.claim.sub','1c000000-0000-4000-8000-000000000004',true);
select throws_ok($$select public.register_email_trainer('No OTP')$$,'42501','Email confirmation required','unverified address blocked');
select throws_ok($$select public.accept_student_invitation(repeat('1',43))$$,'42501','Email confirmation required','legacy RPC cannot bypass verification');
select set_config('request.jwt.claim.sub','1c000000-0000-4000-8000-000000000005',true);
select throws_ok($$select public.register_email_trainer('Technical')$$,'42501','Email confirmation required','internal address is not email verification');
select set_config('request.jwt.claim.sub','1c000000-0000-4000-8000-000000000001',true);
select throws_ok($$select public.register_email_trainer(' A ')$$,'22023','Trainer display name must contain between 2 and 120 characters','trainer name validation');
select is((public.register_email_trainer('  First  ')).display_name,'First','trainer name trimmed');
select is((public.register_email_trainer('Retry')).display_name,'First','lost response retry does not edit trainer');
select set_config('request.jwt.claim.sub','1c000000-0000-4000-8000-000000000002',true);
select is((public.register_email_trainer('Second')).role::text,'trainer','second trainer');
reset role;

insert into public.students (id, created_by, name, height_cm)
select ('2c000000-0000-4000-8000-00000000000'||n)::uuid,
  ('1c000000-0000-4000-8000-00000000000'||n)::uuid, 'Original', 171 from generate_series(1,2) n;
insert into public.trainer_student_relationships (trainer_id, student_id, status)
select created_by,id,'invited' from public.students where id::text like '2c000000-0000-4000-8000-00000000000_';
insert into public.student_invitations (relationship_id,token_hash,expires_at)
select id,extensions.digest(repeat(right(trainer_id::text,1),43),'sha256'),now()+interval '1 day'
from public.trainer_student_relationships where student_id::text like '2c000000-0000-4000-8000-00000000000_';

set local role authenticated;
select throws_ok($$select public.accept_student_invitation(repeat('1',43),'Trainer')$$,'P0002','Invitation is not available','trainer cannot become student');
select set_config('request.jwt.claim.sub','1c000000-0000-4000-8000-000000000003',true);
select throws_ok($$select public.accept_student_invitation(repeat('1',43),repeat('a',121))$$,'22023','Student display name must contain between 2 and 120 characters','invalid name leaves invitation intact');
select is((public.accept_student_invitation(repeat('1',43),'  Марина  ')).student_id::text,
  '2c000000-0000-4000-8000-000000000001','new student claims existing row');
select is((public.accept_student_invitation(repeat('1',43),'Retry')).status::text,'active','retry does not rename');
select is((public.accept_student_invitation(repeat('2',43),'Other')).student_id::text,
  '2c000000-0000-4000-8000-000000000001','email student can add another trainer');
select throws_ok($$select public.register_email_trainer('Switch')$$,'42501','Account is not a trainer','role immutable');
select set_config('request.jwt.claim.sub','1c000000-0000-4000-8000-000000000006',true);
select throws_ok($$select public.accept_student_invitation(repeat('1',43),'Another')$$,
  'P0002','Invitation is not available','another user cannot claim used link');
reset role;

select ok((select p.display_name='Марина' and s.name=p.display_name and s.height_cm=171
  from public.profiles p join public.students s on s.account_id=p.id
  where p.id='1c000000-0000-4000-8000-000000000003'), 'name is consistent and other student data preserved');
select is((select count(*)::int from public.trainer_student_relationships
  where student_id='2c000000-0000-4000-8000-000000000001' and status='active'),2,'both relationships active');
select * from finish();
rollback;
