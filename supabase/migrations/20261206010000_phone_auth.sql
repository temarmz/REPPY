-- Both providers resolve an immutable profile id before entering the same
-- transaction. Never use a student or profile contact number as identity.
create function private.attach_student_invitation(p_token text, v_profile_id uuid)
returns public.trainer_student_relationships
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile_role public.app_role;
  v_existing_student public.students%rowtype;
  v_invited_student public.students%rowtype;
  v_relationship public.trainer_student_relationships%rowtype;
  v_invitation public.student_invitations%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if p_token is null
    or char_length(p_token) not between 40 and 128
    or v_profile_id is null
  then
    raise exception 'Invitation is not available: invalid' using errcode = 'P0002';
  end if;

  select profile.role
  into v_profile_role
  from public.profiles profile
  where profile.id = v_profile_id;

  if v_profile_role is distinct from 'student' then
    raise exception 'Account is not a student' using errcode = '42501';
  end if;

  select student.*
  into v_existing_student
  from public.students student
  where student.account_id = v_profile_id
  for update;

  if not found then
    raise exception 'Student profile is incomplete' using errcode = 'P0002';
  end if;

  select invitation.*
  into v_invitation
  from public.student_invitations invitation
  where invitation.token_hash = extensions.digest(p_token, 'sha256')
  for update;

  if not found then
    raise exception 'Invitation is not available: invalid' using errcode = 'P0002';
  end if;

  select relationship.*
  into v_relationship
  from public.trainer_student_relationships relationship
  where relationship.id = v_invitation.relationship_id
  for update;

  select student.*
  into v_invited_student
  from public.students student
  where student.id = v_relationship.student_id
  for update;

  if v_invitation.accepted_at is not null then
    if v_invitation.accepted_by = v_profile_id
      and v_relationship.status = 'active'
      and v_relationship.student_id = v_existing_student.id
    then
      return v_relationship;
    end if;
    raise exception 'Invitation is not available: used' using errcode = 'P0002';
  end if;
  if v_invitation.expires_at <= v_now then
    raise exception 'Invitation is not available: expired' using errcode = 'P0002';
  end if;
  if v_invitation.revoked_at is not null then
    raise exception 'Invitation is not available: revoked' using errcode = 'P0002';
  end if;
  if v_relationship.status <> 'invited'
    or v_invited_student.account_id is not null
  then
    raise exception 'Invitation is not available: used' using errcode = 'P0002';
  end if;
  if exists (
    select 1
    from public.trainer_student_relationships relationship
    where relationship.trainer_id = v_relationship.trainer_id
      and relationship.student_id = v_existing_student.id
  ) then
    raise exception 'Trainer relationship already exists' using errcode = '23505';
  end if;

  update public.trainer_student_relationships relationship
  set student_id = v_existing_student.id,
      status = 'active'
  where relationship.id = v_relationship.id
  returning relationship.* into v_relationship;

  update public.student_invitations invitation
  set accepted_at = v_now,
      accepted_by = v_profile_id
  where invitation.id = v_invitation.id;

  update public.student_invitations invitation
  set revoked_at = v_now
  where invitation.relationship_id = v_relationship.id
    and invitation.id <> v_invitation.id
    and invitation.accepted_at is null
    and invitation.revoked_at is null;

  delete from public.students student
  where student.id = v_invited_student.id
    and student.account_id is null
    and not exists (
      select 1
      from public.trainer_student_relationships relationship
      where relationship.student_id = student.id
    );

  return v_relationship;
end;
$$;

revoke all on function private.attach_student_invitation(text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.accept_existing_student_invitation_from_telegram(
  p_token text, p_telegram_user_id bigint
)
returns public.trainer_student_relationships
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile_id uuid;
begin
  if p_token is null
    or char_length(p_token) not between 40 and 128
    or p_telegram_user_id is null
    or p_telegram_user_id <= 0
  then
    raise exception 'Invitation is not available: invalid' using errcode = 'P0002';
  end if;

  select account.profile_id
  into v_profile_id
  from public.telegram_accounts account
  where account.telegram_user_id = p_telegram_user_id
  for update;

  if not found then
    raise exception 'Telegram account is not linked' using errcode = 'P0002';
  end if;

  return private.attach_student_invitation(p_token, v_profile_id);
end;
$$;

create or replace function public.accept_student_invitation(p_token text)
returns public.trainer_student_relationships
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := auth.uid();
  v_role public.app_role;
  v_phone text;
  v_verified boolean;
begin
  select phone, phone_confirmed_at is not null into v_phone, v_verified
  from auth.users where id = v_id for update;
  if not found then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select role into v_role from public.profiles where id = v_id;
  if not found then
    if nullif(v_phone, '') is not null and not v_verified then
      raise exception 'Phone confirmation required' using errcode = '42501';
    end if;
    return private.accept_student_invitation(p_token);
  end if;
  if v_role <> 'student' then
    raise exception 'Invitation is not available' using errcode = 'P0002';
  end if;
  if (v_verified and nullif(v_phone, '') is not null)
    or exists (select 1 from public.telegram_accounts where profile_id = v_id)
  then
    return private.attach_student_invitation(p_token, v_id);
  end if;
  -- Retain the original retry-only behavior for legacy accounts.
  return private.accept_student_invitation(p_token);
end;
$$;

create function public.register_phone_trainer(p_display_name text)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := auth.uid();
  v_name text := btrim(p_display_name);
  v_profile public.profiles%rowtype;
begin
  -- Serialize role selection against invitation acceptance, including retries.
  perform 1 from auth.users where id = v_id
    and nullif(phone, '') is not null and phone_confirmed_at is not null for update;
  if not found then
    raise exception 'Phone confirmation required' using errcode = '42501';
  end if;
  if v_name is null or char_length(v_name) not between 2 and 120 then
    raise exception 'Trainer display name must contain between 2 and 120 characters' using errcode = '22023';
  end if;
  select * into v_profile from public.profiles where id = v_id;
  if not found then
    insert into public.profiles (id, role, display_name)
    values (v_id, 'trainer', v_name) returning * into v_profile;
  elsif v_profile.role <> 'trainer' then
    raise exception 'Account is not a trainer' using errcode = '42501';
  end if;
  return v_profile;
end;
$$;

revoke all on function public.register_phone_trainer(text) from public, anon;
grant execute on function public.register_phone_trainer(text) to authenticated;
