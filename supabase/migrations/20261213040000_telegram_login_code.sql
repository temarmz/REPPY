-- Only the bot and the login endpoint receive the clear code. Keep spent
-- challenges so a retried /start cannot issue again or reset the attempt count.
create table private.telegram_login_codes (
  challenge text primary key check (challenge ~ '^[0-9a-f]{64}$'),
  code_hash text check (code_hash ~ '^[0-9a-f]{64}$'),
  profile_id uuid not null references public.telegram_accounts (profile_id) on delete cascade,
  telegram_user_id bigint not null,
  linked_at timestamptz not null,
  issued_at timestamptz not null default clock_timestamp(),
  failures smallint not null default 0 check (failures between 0 and 5)
);

create unique index telegram_login_codes_open_profile_idx
  on private.telegram_login_codes (profile_id) where code_hash is not null;
create index telegram_login_codes_user_idx
  on private.telegram_login_codes (telegram_user_id, issued_at);
revoke all on private.telegram_login_codes from public, anon, authenticated, service_role;

create function public.issue_telegram_login_code(
  p_challenge text, p_code_hash text, p_telegram_user_id bigint
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account public.telegram_accounts%rowtype;
begin
  if coalesce(p_challenge, '') !~ '^[0-9a-f]{64}$'
    or coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$'
    or coalesce(p_telegram_user_id, 0) <= 0 then
    return false;
  end if;

  -- Both RPCs lock the binding first, serializing issue, consume and relink.
  select * into v_account from public.telegram_accounts
  where telegram_user_id = p_telegram_user_id
  for update;
  if not found then return false; end if;

  if exists (
    select 1 from private.telegram_login_codes
    where telegram_user_id = p_telegram_user_id
      and issued_at > clock_timestamp() - interval '30 seconds'
  ) then return false; end if;

  -- Reserve the challenge before retiring the previous code. A duplicate,
  -- even from another sender, must leave the current valid code untouched.
  insert into private.telegram_login_codes (challenge, profile_id, telegram_user_id, linked_at)
  values (p_challenge, v_account.profile_id, p_telegram_user_id, v_account.linked_at)
  on conflict (challenge) do nothing;
  if not found then return false; end if;

  update private.telegram_login_codes set code_hash = null
  where profile_id = v_account.profile_id and code_hash is not null;
  update private.telegram_login_codes set code_hash = p_code_hash
  where challenge = p_challenge;
  return true;
end;
$$;

create function public.consume_telegram_login_code(p_challenge text, p_code_hash text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code private.telegram_login_codes%rowtype;
begin
  if coalesce(p_challenge, '') !~ '^[0-9a-f]{64}$'
    or coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  perform 1
  from public.telegram_accounts a
  join private.telegram_login_codes c
    on (c.profile_id, c.telegram_user_id, c.linked_at) = (a.profile_id, a.telegram_user_id, a.linked_at)
  where c.challenge = p_challenge and c.code_hash is not null
  for update of a;
  if not found then return null; end if;

  -- Re-read after acquiring the binding lock: another request may have
  -- consumed, replaced or exhausted the challenge while we waited.
  select * into v_code from private.telegram_login_codes
  where challenge = p_challenge and code_hash is not null
  for update;
  if not found or v_code.issued_at <= clock_timestamp() - interval '5 minutes' then
    return null;
  end if;

  if v_code.code_hash <> p_code_hash then
    update private.telegram_login_codes
    set failures = failures + 1,
        code_hash = case when failures + 1 < 5 then code_hash end
    where challenge = p_challenge;
    return null;
  end if;

  update private.telegram_login_codes set code_hash = null where challenge = p_challenge;
  return v_code.profile_id;
end;
$$;

revoke all on function public.issue_telegram_login_code(text, text, bigint),
  public.consume_telegram_login_code(text, text) from public, anon, authenticated;
grant execute on function public.issue_telegram_login_code(text, text, bigint),
  public.consume_telegram_login_code(text, text) to service_role;
