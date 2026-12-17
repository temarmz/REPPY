-- First real address on a Telegram/phone profile. Only link-email has the
-- HMAC secret. Store neither the address nor the OTP in the challenge table.
create table private.email_link_codes (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  address_hash bytea not null check (octet_length(address_hash) = 32),
  code_hash text check (code_hash ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz not null,
  failures smallint not null default 0 check (failures between 0 and 5),
  verified_at timestamptz
);
revoke all on private.email_link_codes from public, anon, authenticated, service_role;

create function public.email_link_challenge(
  p_profile_id uuid, p_email text, p_code_hash text, p_verify boolean
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_user auth.users%rowtype;
  v_email text := lower(btrim(p_email));
  v_address_hash bytea := extensions.digest(v_email, 'sha256');
  v_code private.email_link_codes%rowtype;
  v_now timestamptz;
  v_limit jsonb;
begin
  if not private.is_reppy_email(v_email) or coalesce(p_code_hash,'') !~ '^[0-9a-f]{64}$'
    or p_verify is null then
    raise exception 'Invalid challenge' using errcode = '22023';
  end if;
  select * into v_user from auth.users where id = p_profile_id for update;
  if not found or not exists (select 1 from public.profiles where id = p_profile_id)
    or not (
      (nullif(v_user.phone, '') is not null and v_user.phone_confirmed_at is not null)
      or exists (select 1 from public.telegram_accounts where profile_id = p_profile_id)
    ) then
    return jsonb_build_object('status', 'forbidden');
  end if;
  if lower(v_user.email) = v_email and v_user.email_confirmed_at is not null then
    return jsonb_build_object('status', 'linked');
  end if;
  if nullif(v_user.email,'') is not null and lower(v_user.email) not like '%@users.reppy.invalid' then
    return jsonb_build_object('status', 'email_unavailable');
  end if;

  select * into v_code from private.email_link_codes where profile_id = p_profile_id for update;
  v_now := clock_timestamp();
  if not p_verify then
    if v_code.issued_at > v_now - interval '60 seconds'
      or v_code.verified_at > v_now - interval '60 seconds' then
      return jsonb_build_object('status', 'rate_limited', 'retryAfterSeconds',
        ceil(extract(epoch from greatest(v_code.issued_at,v_code.verified_at) + interval '60 seconds' - v_now)));
    end if;
    -- The shared rate limiter locks its key, also across different callers.
    v_limit := public.consume_telegram_auth_rate_limit(
      encode(extensions.digest('link-email:' || v_email, 'sha256'), 'hex'), 1, 60, 60);
    if not (v_limit->>'allowed')::boolean then
      return v_limit || jsonb_build_object('status','rate_limited');
    end if;
    insert into private.email_link_codes (profile_id, address_hash, code_hash, issued_at)
      values (p_profile_id, v_address_hash, p_code_hash, v_now)
      on conflict (profile_id) do update set address_hash = excluded.address_hash,
        code_hash = excluded.code_hash, issued_at = excluded.issued_at, failures = 0, verified_at = null;
    return jsonb_build_object('status', 'send');
  end if;

  if v_code.code_hash is null or v_code.issued_at <= v_now - interval '10 minutes' then
    return jsonb_build_object('status', 'invalid_code');
  end if;
  if v_code.address_hash <> v_address_hash or v_code.code_hash <> p_code_hash then
    update private.email_link_codes set failures = failures + 1,
      code_hash = case when failures < 4 then code_hash end where profile_id = p_profile_id;
    return jsonb_build_object('status', 'invalid_code');
  end if;
  -- Only disclose a collision to someone who has just proved mailbox ownership.
  update private.email_link_codes set code_hash = null where profile_id = p_profile_id;
  if exists (select 1 from auth.users where lower(email) = v_email and id <> p_profile_id) then
    return jsonb_build_object('status', 'email_unavailable');
  end if;
  update private.email_link_codes set verified_at = v_now where profile_id = p_profile_id;
  return jsonb_build_object('status', 'verified');
end;
$$;
revoke all on function public.email_link_challenge(uuid,text,text,boolean) from public, anon, authenticated;
grant execute on function public.email_link_challenge(uuid,text,text,boolean) to service_role;

-- Supabase Auth updates the user and identities in its own transaction. A
-- delayed Admin API response must not replace a real email set concurrently,
-- including the phone -> synthetic-email fallback in telegramSession.
create function private.guard_first_email_link()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if lower(new.email) like '%@users.reppy.invalid'
    or exists (
      select 1 from private.email_link_codes
      where profile_id = old.id and verified_at is not null
        and address_hash = extensions.digest(lower(new.email), 'sha256')
    )
  then
    raise exception 'Email already linked' using errcode = '23505';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_first_email_link() from public, anon, authenticated, service_role;
create trigger guard_first_email_link before update of email on auth.users
  for each row when (
    nullif(old.email, '') is not null and lower(old.email) not like '%@users.reppy.invalid'
    and lower(old.email) is distinct from lower(new.email)
    and lower(old.email_change) is distinct from lower(new.email)
  ) execute function private.guard_first_email_link();
