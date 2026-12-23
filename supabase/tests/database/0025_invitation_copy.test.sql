begin;
select plan(14);

insert into auth.users (id, email, email_confirmed_at) values
  ('ad000000-0000-4000-8000-000000000001', 'trainer-copy@example.com', now()),
  ('ad000000-0000-4000-8000-000000000002', 'student-copy@example.com', now());
insert into public.profiles (id, role, display_name) values
  ('ad000000-0000-4000-8000-000000000001', 'trainer', 'Trainer');
create temporary table links (label text primary key, payload jsonb);
grant select, insert on links to authenticated;
grant select on links to anon;

select ok(not has_function_privilege('authenticated', 'private.student_invitation_token(uuid)', 'execute')
  and not has_function_privilege('anon', 'private.student_invitation_token(uuid)', 'execute'),
  'clients cannot generate tokens from invitation ids');
select ok(not has_column_privilege('authenticated', 'public.student_invitations', 'legacy_token_hash', 'select'),
  'the legacy hash is not exposed to trainers');

select set_config('request.jwt.claim.sub', 'ad000000-0000-4000-8000-000000000001', true);
set local role authenticated;
insert into links values
  ('original', public.create_student_with_invitation('Student')),
  ('other', public.create_student_with_invitation('Other student'));
insert into links select 'copy', public.create_student_invitation((payload->>'relationshipId')::uuid)
  from links where label = 'original';
select is((select payload from links where label = 'copy'),
  (select payload - 'studentName' - 'studentId' from links where label = 'original'),
  'copy after creating a student recovers the original link without extending it');
select isnt((select payload->>'token' from links where label = 'copy'),
  (select payload->>'token' from links where label = 'other'),
  'different invitations get distinct tokens');
reset role;

-- Simulate two rows upgraded while their original random tokens were live.
update public.student_invitations i set legacy_token_hash =
  extensions.digest(repeat(case when l.label = 'original' then 'a' else 'b' end, 43), 'sha256')
from links l where l.label in ('original','other') and i.id = (l.payload->>'invitationId')::uuid;
set local role anon;
select is(public.get_student_invitation_preview(repeat('a',43)),
  public.get_student_invitation_preview((select payload->>'token' from links where label = 'copy')),
  'original pre-migration URL and a new copy preview the same student and expiry');
reset role;

set local role authenticated;
select ok(public.revoke_student_invitation((select (payload->>'invitationId')::uuid from links where label='other')),
  'trainer can revoke the shared invitation');
select throws_like($$select public.get_student_invitation_preview(repeat('b',43))$$, '%revoked%',
  'explicit revocation closes the original pre-migration URL');
select throws_like($$select public.get_student_invitation_preview((select payload->>'token' from links where label='other'))$$,
  '%revoked%', 'explicit revocation also closes the copied URL');
insert into links select 'renewed', public.create_student_invitation((payload->>'relationshipId')::uuid)
  from links where label = 'other';
select isnt((select payload->>'token' from links where label = 'renewed'),
  (select payload->>'token' from links where label = 'other'), 'after revocation the next copy creates a fresh link');
select is(public.get_student_invitation_preview((select payload->>'token' from links where label='renewed'))->>'studentName',
  'Other student', 'fresh link opens the original card');

select set_config('request.jwt.claim.sub', 'ad000000-0000-4000-8000-000000000002', true);
select lives_ok($$select public.accept_student_invitation(repeat('a',43))$$, 'the original URL still works');
select lives_ok($$select public.accept_student_invitation((select payload->>'token' from links where label='copy'))$$,
  'the same account can retry via the copied link');
reset role;
set local role anon;
select throws_like($$select public.get_student_invitation_preview(repeat('a',43))$$, '%used%',
  'acceptance closes the original URL');
select throws_like($$select public.get_student_invitation_preview((select payload->>'token' from links where label='copy'))$$,
  '%used%', 'acceptance closes the copied URL');
reset role;
select * from finish();
rollback;
