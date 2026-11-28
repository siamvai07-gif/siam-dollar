-- Allow the key-gated verify-admin Edge Function to call the existing admin RPCs
-- with its server-only service-role client, without changing client-side RLS.
create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(auth.role() = 'service_role', false)
    or exists (select 1 from public.admin_members m where m.user_id = auth.uid());
$$;

revoke all on function public.is_platform_admin() from public, anon;
grant execute on function public.is_platform_admin() to authenticated, service_role;

-- Key-only login has no authenticated user ID, so throttle by an HMAC of the
-- connecting IP address instead. Raw IPs and keys are never stored.
create table public.admin_key_access_attempts (
  ip_hash text primary key check (ip_hash ~ '^[0-9a-f]{64}$'),
  attempts smallint not null default 0 check (attempts between 0 and 5),
  window_started_at timestamptz not null default now(),
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.admin_key_access_attempts enable row level security;
revoke all on public.admin_key_access_attempts from public, anon, authenticated;
grant all on public.admin_key_access_attempts to service_role;

create or replace function public.record_admin_key_access_attempt(
  p_ip_hash text,
  p_key_valid boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_attempt public.admin_key_access_attempts%rowtype;
  v_now timestamptz := clock_timestamp();
  v_next smallint;
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid rate-limit identity' using errcode = '22023';
  end if;

  insert into public.admin_key_access_attempts (ip_hash)
    values (p_ip_hash)
    on conflict (ip_hash) do nothing;
  select * into v_attempt from public.admin_key_access_attempts a
    where a.ip_hash = p_ip_hash for update;

  if v_attempt.locked_until is not null and v_attempt.locked_until > v_now then
    return jsonb_build_object(
      'allowed', false,
      'locked', true,
      'retry_after_seconds', greatest(1, ceil(extract(epoch from (v_attempt.locked_until - v_now)))::integer)
    );
  end if;

  if v_attempt.window_started_at <= v_now - interval '15 minutes' then
    update public.admin_key_access_attempts
      set attempts = 0, window_started_at = v_now, locked_until = null, updated_at = v_now
      where ip_hash = p_ip_hash
      returning * into v_attempt;
  end if;

  if coalesce(p_key_valid, false) then
    update public.admin_key_access_attempts
      set attempts = 0, window_started_at = v_now, locked_until = null, updated_at = v_now
      where ip_hash = p_ip_hash;
    return jsonb_build_object('allowed', true, 'locked', false);
  end if;

  v_next := v_attempt.attempts + 1;
  if v_next >= 5 then
    update public.admin_key_access_attempts
      set attempts = 5, locked_until = v_now + interval '15 minutes', updated_at = v_now
      where ip_hash = p_ip_hash;
    return jsonb_build_object('allowed', false, 'locked', true, 'retry_after_seconds', 900);
  end if;

  update public.admin_key_access_attempts set attempts = v_next, updated_at = v_now
    where ip_hash = p_ip_hash;
  return jsonb_build_object('allowed', false, 'locked', false, 'remaining_attempts', 5 - v_next);
end;
$$;

revoke all on function public.record_admin_key_access_attempt(text, boolean) from public, anon, authenticated;
grant execute on function public.record_admin_key_access_attempt(text, boolean) to service_role;

-- The allowlisted Edge Function uses service_role; browser roles retain their existing rights.
grant execute on function public.review_deposit(uuid, text, text) to service_role;
grant execute on function public.update_platform_settings(numeric, integer, bigint, bigint, integer) to service_role;
grant execute on function public.update_payment_method(text, text, text, text, text, boolean) to service_role;
grant execute on function public.admin_set_user_status(uuid, text) to service_role;
grant execute on function public.admin_review_card_application(uuid, text, text) to service_role;
grant execute on function public.admin_overview() to service_role;
grant execute on function public.admin_list_users(text, integer, integer) to service_role;
grant execute on function public.admin_list_deposits(text, integer) to service_role;
grant execute on function public.admin_list_ledger(integer) to service_role;
