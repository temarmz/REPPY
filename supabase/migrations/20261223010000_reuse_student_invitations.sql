create extension if not exists supabase_vault;

-- A retry must reproduce the same bearer token without persisting it in clear.
-- Keep the key outside the application schema and out of migration output.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'reppy_student_invitation_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'),
      'reppy_student_invitation_v1', 'REPPY student invitation HMAC key v1');
  end if;
end;
$$;

create function private.student_invitation_token(p_id uuid)
returns text language plpgsql stable strict set search_path = ''
as $$
declare
  v_key text;
begin
  select decrypted_secret into strict v_key from vault.decrypted_secrets
    where name = 'reppy_student_invitation_v1';
  if v_key is null or length(v_key) <> 64 then
    raise exception 'Invitation key is unavailable';
  end if;
  return translate(rtrim(encode(extensions.hmac('student-invitation:v1:' || p_id::text,
    v_key, 'sha256'), 'base64'), '='), '+/', '-_');
end;
$$;
revoke all on function private.student_invitation_token(uuid) from public, anon, authenticated, service_role;

-- Previously issued random tokens cannot be recovered. Resolve both hashes
-- to ONE row, so consumption, revocation and expiry always cover both links.
alter table public.student_invitations add column legacy_token_hash bytea
  check (octet_length(legacy_token_hash) = 32);
create unique index student_invitations_legacy_token_idx on public.student_invitations (legacy_token_hash)
  where legacy_token_hash is not null;

update public.student_invitations
set legacy_token_hash = token_hash,
    token_hash = extensions.digest(private.student_invitation_token(id), 'sha256')
where accepted_at is null and revoked_at is null and expires_at > clock_timestamp();

-- Keep the existing identity checks, locks, signatures, owners and grants
-- of all four readers. Abort if any lookup has changed since this migration.
do $migration$
declare
  target regprocedure;
  definition text;
  lookup constant text := 'invitation.token_hash = extensions.digest(p_token, ''sha256'')';
begin
  foreach target in array array[
    'public.get_student_invitation_preview(text)'::regprocedure,
    'public.accept_student_invitation_from_telegram(text,uuid,bigint,bigint,text,text)'::regprocedure,
    'private.accept_student_invitation(text)'::regprocedure,
    'private.attach_student_invitation(text,uuid)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    if position(lookup in definition) = 0 then
      raise exception 'Expected a token lookup in %', target;
    end if;
    execute replace(definition, lookup,
      '(' || lookup || ' or invitation.legacy_token_hash = extensions.digest(p_token, ''sha256''))');
  end loop;
end;
$migration$;

create or replace function public.create_student_invitation(p_relationship_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_invitation public.student_invitations%rowtype;
  v_token text;
  v_now timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  -- Serialize simultaneous copies from different devices with the original
  -- relationship lock. Read the clock only after acquiring the lock.
  perform 1 from public.trainer_student_relationships relationship
  join public.students student on student.id = relationship.student_id
  where relationship.id = p_relationship_id
    and relationship.trainer_id = auth.uid()
    and relationship.status = 'invited'
    and student.account_id is null
  for update of relationship, student;
  if not found then
    raise exception 'Invitation can only be created for an unregistered student' using errcode = '42501';
  end if;

  v_now := clock_timestamp();
  select * into v_invitation from public.student_invitations
  where relationship_id = p_relationship_id and accepted_at is null and revoked_at is null;

  if found and v_invitation.expires_at > v_now then
    v_token := private.student_invitation_token(v_invitation.id);
    if extensions.digest(v_token, 'sha256') is distinct from v_invitation.token_hash then
      raise exception 'Invitation key does not match the active invitation';
    end if;
  else
    if v_invitation.id is not null then
      update public.student_invitations set revoked_at = v_now where id = v_invitation.id;
    end if;
    v_invitation.id := gen_random_uuid();
    v_token := private.student_invitation_token(v_invitation.id);
    insert into public.student_invitations (id, relationship_id, token_hash, expires_at)
    values (v_invitation.id, p_relationship_id, extensions.digest(v_token, 'sha256'), v_now + interval '48 hours')
    returning * into v_invitation;
  end if;

  return jsonb_build_object(
    'invitationId', v_invitation.id,
    'relationshipId', v_invitation.relationship_id,
    'token', v_token,
    'expiresAt', v_invitation.expires_at
  );
end;
$$;
