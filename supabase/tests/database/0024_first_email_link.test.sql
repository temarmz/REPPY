begin;
select plan(21);

select ok(not has_function_privilege('authenticated','public.email_link_challenge(uuid,text,text,boolean)','execute')
  and not has_function_privilege('anon','public.email_link_challenge(uuid,text,text,boolean)','execute')
  and not has_table_privilege('authenticated','private.email_link_codes','select'),
  'clients cannot read or approve codes');
insert into auth.users (id,phone,phone_confirmed_at,email,email_confirmed_at) values
  ('1d000000-0000-4000-8000-000000000001',null,null,'telegram-700001@users.reppy.invalid',now()),
  ('1d000000-0000-4000-8000-000000000002','15550200002',now(),null,null),
  ('1d000000-0000-4000-8000-000000000003','15550200003',now(),'taken@example.test',now()),
  ('1d000000-0000-4000-8000-000000000004','15550200004',null,null,null);
insert into public.profiles(id,role,display_name) select id,'trainer','Trainer' from auth.users
  where id::text like '1d000000-0000-4000-8000-00000000000_';
insert into public.telegram_accounts(profile_id,telegram_user_id,chat_id,first_name)
values ('1d000000-0000-4000-8000-000000000001',700001,700001,'Trainer');

create function pg_temp.attempt(n int, email text, proof text, verify boolean default false)
returns text language sql as $$
  select public.email_link_challenge(('1d000000-0000-4000-8000-00000000000'||n)::uuid,
    email,repeat(proof,64),verify)->>'status'
$$;
grant execute on function pg_temp.attempt(int,text,text,boolean) to service_role;
set local role service_role;
select is(pg_temp.attempt(4,'new@example.test','1'),'forbidden','requires old verified identity');
select is(pg_temp.attempt(3,'new@example.test','1'),'email_unavailable','cannot change real address');
select is(pg_temp.attempt(1,'new@example.test','1'),'send','Telegram profile can request a code');
select is(pg_temp.attempt(1,'different@example.test','2'),'rate_limited','per-user resend delay');
select is(pg_temp.attempt(2,'new@example.test','2'),'rate_limited','same address limited across accounts');
select is(pg_temp.attempt(1,'different@example.test','1',true),'invalid_code','wrong email');
select is(pg_temp.attempt(2,'new@example.test','1',true),'invalid_code','wrong user');
reset role;

update private.email_link_codes set issued_at=now()-interval '61 seconds'
  where profile_id='1d000000-0000-4000-8000-000000000001';
select is(pg_temp.attempt(1,'reissued@example.test','2'),'send','resend allowed after one minute');
select is(pg_temp.attempt(1,'new@example.test','1',true),'invalid_code','old code retired');
select is(pg_temp.attempt(1,'reissued@example.test','2',true),'verified','new code works');
select is(pg_temp.attempt(1,'reissued@example.test','2',true),'invalid_code','code is consumed once');

-- A concurrent change wins even if the Edge Function has already checked the code.
update auth.users set email='racing@example.test' where id='1d000000-0000-4000-8000-000000000001';
select throws_ok($$update auth.users set email='reissued@example.test' where id='1d000000-0000-4000-8000-000000000001'$$,
  '23505','Email already linked','delayed update cannot replace real address');

select is(pg_temp.attempt(2,'taken@example.test','3'),'send','availability is private before verification');
select is(pg_temp.attempt(2,'taken@example.test','3',true),'email_unavailable','cannot acquire another account email');
update private.email_link_codes set issued_at=now()-interval '61 seconds'
  where profile_id='1d000000-0000-4000-8000-000000000002';
select is(pg_temp.attempt(2,'failures@example.test','4'),'send','phone profile can request a code');
do $$begin for i in 1..5 loop perform pg_temp.attempt(2,'failures@example.test','5',true);end loop;end$$;
select is(pg_temp.attempt(2,'failures@example.test','4',true),'invalid_code','five failures retire the code');
update private.email_link_codes set issued_at=now()-interval '61 seconds'
  where profile_id='1d000000-0000-4000-8000-000000000002';
select is(pg_temp.attempt(2,'expired@example.test','6'),'send','new challenge allowed');
update private.email_link_codes set issued_at=now()-interval '10 minutes'
  where profile_id='1d000000-0000-4000-8000-000000000002';
select is(pg_temp.attempt(2,'expired@example.test','6',true),'invalid_code','expires in ten minutes');
update auth.users set email='linked@example.test', email_confirmed_at=now()
where id='1d000000-0000-4000-8000-000000000002';
select is(pg_temp.attempt(2,'linked@example.test','7',true),'linked','lost response retry returns success for the same owner');
select throws_ok($$update auth.users set email='phone-2@users.reppy.invalid' where id='1d000000-0000-4000-8000-000000000002'$$,
  '23505','Email already linked','late Telegram exchange cannot undo binding');
select * from finish();
rollback;
