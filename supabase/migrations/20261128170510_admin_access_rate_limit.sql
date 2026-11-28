-- Throttle master-key verification without storing client IP addresses.
create table public.admin_access_attempts (
  user_id uuid not null references auth.users(id) on delete cascade,
  ip_hash text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
  attempts smallint not null default 0 check (attempts between 0 and 5),
  window_started_at timestamptz not null default now(),
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, ip_hash)
);
alter table public.admin_access_attempts enable row level security;
revoke all on public.admin_access_attempts from public, anon, authenticated;
grant all on public.admin_access_attempts to service_role;

create or replace function public.record_admin_access_attempt(
  p_user_id uuid,
  p_ip_hash text,
  p_key_valid boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.admin_access_attempts%rowtype;
  v_now timestamptz := clock_timestamp();
  v_next smallint;
begin
  if p_user_id is null or p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid rate-limit identity' using errcode = '22023';
  end if;

  insert into public.admin_access_attempts (user_id, ip_hash)
    values (p_user_id, p_ip_hash)
    on conflict (user_id, ip_hash) do nothing;
  select * into v_attempt from public.admin_access_attempts a
    where a.user_id = p_user_id and a.ip_hash = p_ip_hash for update;

  if v_attempt.locked_until is not null and v_attempt.locked_until > v_now then
    return jsonb_build_object(
      'allowed', false,
      'locked', true,
      'retry_after_seconds', greatest(1, ceil(extract(epoch from (v_attempt.locked_until - v_now)))::integer)
    );
  end if;

  if v_attempt.window_started_at <= v_now - interval '15 minutes' then
    update public.admin_access_attempts set attempts = 0, window_started_at = v_now, locked_until = null, updated_at = v_now
      where user_id = p_user_id and ip_hash = p_ip_hash
      returning * into v_attempt;
  end if;

  if coalesce(p_key_valid, false) then
    update public.admin_access_attempts set attempts = 0, window_started_at = v_now, locked_until = null, updated_at = v_now
      where user_id = p_user_id and ip_hash = p_ip_hash;
    return jsonb_build_object('allowed', true, 'locked', false);
  end if;

  v_next := v_attempt.attempts + 1;
  if v_next >= 5 then
    update public.admin_access_attempts set attempts = 5, locked_until = v_now + interval '15 minutes', updated_at = v_now
      where user_id = p_user_id and ip_hash = p_ip_hash;
    return jsonb_build_object('allowed', false, 'locked', true, 'retry_after_seconds', 900);
  end if;

  update public.admin_access_attempts set attempts = v_next, updated_at = v_now
    where user_id = p_user_id and ip_hash = p_ip_hash;
  return jsonb_build_object('allowed', false, 'locked', false, 'remaining_attempts', 5 - v_next);
end;
$$;

revoke all on function public.record_admin_access_attempt(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.record_admin_access_attempt(uuid, text, boolean) to service_role;
