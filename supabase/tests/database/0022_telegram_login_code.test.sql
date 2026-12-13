begin;
select plan(30);

select ok(not has_function_privilege(role_name, 'public.issue_telegram_login_code(text,text,bigint)', 'execute')
  and not has_function_privilege(role_name, 'public.consume_telegram_login_code(text,text)', 'execute'),
  role_name || ' cannot issue or consume codes')
from (values ('anon'), ('authenticated')) roles(role_name);
select ok(not has_table_privilege(role_name, 'private.telegram_login_codes', 'select,insert,update,delete'),
  role_name || ' cannot read or change stored digests')
from (values ('anon'), ('authenticated'), ('service_role')) roles(role_name);

insert into auth.users (id) values
  ('1b000000-0000-4000-8000-000000000001'),
  ('1b000000-0000-4000-8000-000000000002');
insert into public.profiles (id, role, display_name) values
  ('1b000000-0000-4000-8000-000000000001', 'trainer', 'Trainer'),
  ('1b000000-0000-4000-8000-000000000002', 'student', 'Student');
insert into public.telegram_accounts (profile_id, telegram_user_id, chat_id, first_name) values
  ('1b000000-0000-4000-8000-000000000001', 660001, 660001, 'Trainer'),
  ('1b000000-0000-4000-8000-000000000002', 660002, 660002, 'Student');

set local role service_role;
select ok(not public.issue_telegram_login_code(repeat('a',64), repeat('1',64), 660003), 'unlinked Telegram rejected');
select ok(not public.issue_telegram_login_code(repeat('x',64), repeat('1',64), 660001), 'invalid challenge rejected');
select ok(not public.issue_telegram_login_code(repeat('a',64), '12345678', 660001), 'plaintext rejected');
select ok(public.issue_telegram_login_code(repeat('a',64), repeat('1',64), 660001), 'trainer receives code');
select ok(not public.issue_telegram_login_code(repeat('a',64), repeat('2',64), 660002), 'another sender cannot claim the challenge');
select ok(public.issue_telegram_login_code(repeat('b',64), repeat('2',64), 660002), 'student receives independent code');
select is(public.consume_telegram_login_code(repeat('a',64), null), null::uuid, 'null digest cannot authenticate');
select is(public.consume_telegram_login_code(repeat('a',64), repeat('2',64)), null::uuid, 'wrong code denied');
select is(public.consume_telegram_login_code(repeat('a',64), repeat('1',64)),
  '1b000000-0000-4000-8000-000000000001'::uuid, 'trainer login returns the original UUID');
select is(public.consume_telegram_login_code(repeat('a',64), repeat('1',64)), null::uuid, 'success is single-use');
select ok(not public.issue_telegram_login_code(repeat('c',64), repeat('3',64), 660001), 'consumption preserves cooldown');
select is(public.consume_telegram_login_code(repeat('b',64), repeat('2',64)),
  '1b000000-0000-4000-8000-000000000002'::uuid, 'student login returns the original UUID');
reset role;

update private.telegram_login_codes set issued_at = clock_timestamp() - interval '31 seconds';
set local role service_role;
select ok(not public.issue_telegram_login_code(repeat('a',64), repeat('3',64), 660001), 'spent challenge stays spent after cooldown');
select ok(public.issue_telegram_login_code(repeat('c',64), repeat('3',64), 660001), 'new challenge accepted after cooldown');
do $$
begin
  for i in 1..4 loop
    perform public.consume_telegram_login_code(repeat('c',64), repeat('0',64));
  end loop;
end;
$$;
reset role;
update private.telegram_login_codes set issued_at = clock_timestamp() - interval '31 seconds' where challenge = repeat('c',64);
select ok(not public.issue_telegram_login_code(repeat('c',64), repeat('4',64), 660001), 'repeat start cannot reissue');
select ok((select failures = 4 and code_hash = repeat('3',64)
  from private.telegram_login_codes where challenge = repeat('c',64)), 'four failures and original digest retained');
select is(public.consume_telegram_login_code(repeat('c',64), repeat('0',64)), null::uuid, 'fifth wrong code denied');
select is(public.consume_telegram_login_code(repeat('c',64), repeat('3',64)), null::uuid, 'exhausted challenge rejects the correct code');

select ok(public.issue_telegram_login_code(repeat('d',64), repeat('4',64), 660001), 'fresh attempt can start');
update private.telegram_login_codes set issued_at = clock_timestamp() - interval '31 seconds' where challenge = repeat('d',64);
select ok(public.issue_telegram_login_code(repeat('e',64), repeat('5',64), 660001), 'replacement issued');
select is(public.consume_telegram_login_code(repeat('d',64), repeat('4',64)), null::uuid, 'replacement invalidates prior code');
update private.telegram_login_codes set issued_at = clock_timestamp() - interval '5 minutes' where challenge = repeat('e',64);
select is(public.consume_telegram_login_code(repeat('e',64), repeat('5',64)), null::uuid, 'expired code denied');

select ok(public.issue_telegram_login_code(repeat('f',64), repeat('6',64), 660002), 'student can request a new code');
update public.telegram_accounts set telegram_user_id = 660003, chat_id = 660003 where telegram_user_id = 660002;
select is(public.consume_telegram_login_code(repeat('f',64), repeat('6',64)), null::uuid, 'replaced Telegram identity denied');
update public.telegram_accounts set telegram_user_id = 660002, chat_id = 660002, linked_at = clock_timestamp()
where telegram_user_id = 660003;
select is(public.consume_telegram_login_code(repeat('f',64), repeat('6',64)), null::uuid, 'relinking cannot restore an old code');

select * from finish();
rollback;
