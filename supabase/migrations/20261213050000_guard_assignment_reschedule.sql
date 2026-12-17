-- Keep a single PostgREST signature. Existing clients omit the revision.
drop function public.request_assignment_reschedule(uuid, date, time);

create function public.request_assignment_reschedule(
  p_assignment_id uuid,
  p_scheduled_for date,
  p_scheduled_time time,
  p_expected_revision bigint default null
)
returns public.assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assignment public.assignments%rowtype;
  v_timezone text;
  v_now timestamptz;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  -- The start RPC takes this same lock before inserting its session.
  select a.* into v_assignment
  from public.assignments a
  where a.id = p_assignment_id
  for update;

  if not found or v_assignment.deleted_at is not null then
    raise exception 'Assignment is not available for rescheduling' using errcode = 'PT409';
  end if;
  if not private.is_relationship_student(v_assignment.relationship_id) then
    raise exception 'Only the assigned student can request rescheduling' using errcode = '42501';
  end if;
  if p_expected_revision is not null and p_expected_revision <> v_assignment.revision then
    raise exception 'Assignment revision conflict' using errcode = 'PT409';
  end if;
  if v_assignment.status <> 'assigned' or v_assignment.format <> 'in-person'
    or v_assignment.reschedule_requested_at is not null
    or exists (select 1 from public.workout_sessions s where s.assignment_id = v_assignment.id)
  then
    raise exception 'Assignment is not available for rescheduling' using errcode = 'PT409';
  end if;

  if p_scheduled_for is null or not isfinite(p_scheduled_for) or p_scheduled_time is null
    or p_scheduled_time >= time '24:00' or extract(second from p_scheduled_time) <> 0
  then
    raise exception 'Requested date and time are invalid' using errcode = '22023';
  end if;
  if p_scheduled_for + p_scheduled_time = date_trunc('minute', v_assignment.scheduled_for + v_assignment.scheduled_time) then
    raise exception 'Requested date or time must change' using errcode = '22023';
  end if;

  select coalesce(nullif(v_assignment.timezone, ''), r.timezone, 'UTC') into v_timezone
  from public.trainer_student_relationships r where r.id = v_assignment.relationship_id;
  v_now := clock_timestamp();
  if p_scheduled_for + p_scheduled_time < date_trunc('minute', v_now at time zone v_timezone) then
    raise exception 'Requested date and time are in the past' using errcode = '22023';
  end if;

  update public.assignments a
  set reschedule_scheduled_for = p_scheduled_for,
      reschedule_scheduled_time = p_scheduled_time,
      reschedule_requested_at = v_now
  where a.id = v_assignment.id
  returning a.* into v_assignment;

  return v_assignment;
end;
$$;

revoke all on function public.request_assignment_reschedule(uuid, date, time, bigint) from public, anon;
grant execute on function public.request_assignment_reschedule(uuid, date, time, bigint) to authenticated;
