-- Email OTP creates an Auth session, never a role. Serialize role selection
-- on the same row as register_phone_trainer, including cross-client retries.
create function private.is_reppy_email(p_email text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    length(p_email) <= 254
    and p_email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:].]+$'
    and lower(p_email) not like '%.invalid', false
  );
$$;

create function public.register_email_trainer(p_display_name text)
returns public.profiles
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid := auth.uid();
  v_name text := regexp_replace(p_display_name, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_profile public.profiles%rowtype;
begin
  perform 1 from auth.users where id = v_id
    and email_confirmed_at is not null and private.is_reppy_email(email) for update;
  if not found then
    raise exception 'Email confirmation required' using errcode = '42501';
  end if;

  select * into v_profile from public.profiles where id = v_id;
  if not found then
    if v_name is null or char_length(v_name) not between 2 and 120 then
      raise exception 'Trainer display name must contain between 2 and 120 characters' using errcode = '22023';
    end if;
    insert into public.profiles (id, role, display_name)
    values (v_id, 'trainer', v_name) returning * into v_profile;
  elsif v_profile.role <> 'trainer' then
    raise exception 'Account is not a trainer' using errcode = '42501';
  end if;
  return v_profile;
end;
$$;

-- The original one-argument RPC remains usable by installed clients. The
-- second argument is only used when claiming a card for the first time.
create function private.claim_student_invitation(p_token text, p_display_name text, p_edit_name boolean)
returns public.trainer_student_relationships
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid := auth.uid();
  v_name text := regexp_replace(p_display_name, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_role public.app_role;
  v_email_verified boolean;
  v_phone_verified boolean;
  v_has_phone boolean;
  v_relationship public.trainer_student_relationships%rowtype;
begin
  select email_confirmed_at is not null and private.is_reppy_email(email),
         phone_confirmed_at is not null and nullif(phone, '') is not null,
         nullif(phone, '') is not null
    into v_email_verified, v_phone_verified, v_has_phone
    from auth.users where id = v_id for update;
  if not found then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select role into v_role from public.profiles where id = v_id;
  if found then
    if v_role <> 'student' then
      raise exception 'Invitation is not available' using errcode = 'P0002';
    end if;
    if v_email_verified or v_phone_verified
      or exists (select 1 from public.telegram_accounts where profile_id = v_id)
    then
      return private.attach_student_invitation(p_token, v_id);
    end if;
    -- Retry only for legacy accounts without a current verified identity.
    return private.accept_student_invitation(p_token);
  end if;

  if not v_email_verified and (p_edit_name or not v_phone_verified) then
    if v_has_phone and not p_edit_name then
      raise exception 'Phone confirmation required' using errcode = '42501';
    end if;
    raise exception 'Email confirmation required' using errcode = '42501';
  end if;
  if p_edit_name and (v_name is null or char_length(v_name) not between 2 and 120) then
    raise exception 'Student display name must contain between 2 and 120 characters' using errcode = '22023';
  end if;

  v_relationship := private.accept_student_invitation(p_token);
  if p_edit_name then
    update public.profiles set display_name = v_name where id = v_id;
    update public.students set name = v_name where id = v_relationship.student_id and account_id = v_id;
  end if;
  return v_relationship;
end;
$$;

create or replace function public.accept_student_invitation(p_token text)
returns public.trainer_student_relationships
language sql security definer set search_path = '' as $$
  select private.claim_student_invitation(p_token, null, false);
$$;

create function public.accept_student_invitation(p_token text, p_display_name text)
returns public.trainer_student_relationships
language sql security definer set search_path = '' as $$
  select private.claim_student_invitation(p_token, p_display_name, true);
$$;

revoke all on function private.is_reppy_email(text),
  private.claim_student_invitation(text,text,boolean) from public, anon, authenticated, service_role;
revoke all on function public.register_email_trainer(text),
  public.accept_student_invitation(text,text) from public, anon;
grant execute on function public.register_email_trainer(text),
  public.accept_student_invitation(text,text) to authenticated;
