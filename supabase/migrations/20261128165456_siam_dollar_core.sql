-- SIAM DOLLAR core schema. Financial writes are performed only by SECURITY DEFINER RPCs.
-- No customer-facing role can mutate balances or ledger history directly.

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default 'Member' check (char_length(full_name) between 1 and 100),
  phone text check (phone is null or char_length(phone) between 8 and 20),
  status text not null default 'active' check (status in ('active', 'suspended')),
  referral_code text not null unique,
  referred_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.wallets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.profiles(id) on delete cascade,
  currency text not null default 'USD' check (currency = 'USD'),
  balance_cents bigint not null default 0 check (balance_cents >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.platform_settings (
  id smallint primary key default 1 check (id = 1),
  bdt_per_usd numeric(12, 4) check (bdt_per_usd is null or bdt_per_usd > 0),
  conversion_fee_bps integer not null default 0 check (conversion_fee_bps between 0 and 5000),
  min_deposit_bdt bigint not null default 500 check (min_deposit_bdt > 0),
  max_deposit_bdt bigint not null default 500000 check (max_deposit_bdt >= min_deposit_bdt),
  referral_reward_cents integer not null default 0 check (referral_reward_cents between 0 and 1000000),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.platform_settings (id, bdt_per_usd, conversion_fee_bps, min_deposit_bdt, max_deposit_bdt, referral_reward_cents)
values (1, null, 0, 500, 500000, 0);

create table public.payment_methods (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code in ('bkash', 'nagad')),
  display_name text not null,
  receiver_name text,
  receiver_account text,
  instructions text not null default '',
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.payment_methods (code, display_name, enabled, instructions)
values
  ('bkash', 'bKash', false, 'A verified receiving account must be configured by an administrator before deposits can be accepted.'),
  ('nagad', 'Nagad', false, 'A verified receiving account must be configured by an administrator before deposits can be accepted.');

create table public.deposit_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  amount_bdt bigint not null check (amount_bdt > 0),
  method_code text not null references public.payment_methods(code),
  sender_phone text not null check (char_length(sender_phone) between 8 and 20),
  transaction_ref text not null check (char_length(transaction_ref) between 4 and 120),
  rate_bdt_per_usd numeric(12, 4) not null check (rate_bdt_per_usd > 0),
  fee_bps integer not null check (fee_bps between 0 and 5000),
  gross_usd_cents bigint not null check (gross_usd_cents > 0),
  fee_usd_cents bigint not null check (fee_usd_cents >= 0),
  net_usd_cents bigint not null check (net_usd_cents > 0),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  idempotency_key uuid not null,
  admin_note text check (admin_note is null or char_length(admin_note) <= 500),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);

create unique index deposit_requests_unique_payment_ref
  on public.deposit_requests (method_code, lower(transaction_ref));
create index deposit_requests_status_created_idx
  on public.deposit_requests (status, created_at desc);
create index deposit_requests_user_created_idx
  on public.deposit_requests (user_id, created_at desc);

create table public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  entry_type text not null check (entry_type in ('deposit', 'referral_reward', 'withdrawal', 'card_purchase', 'refund', 'conversion', 'adjustment')),
  amount_cents bigint not null check (amount_cents <> 0),
  balance_after_cents bigint not null check (balance_after_cents >= 0),
  description text not null check (char_length(description) between 1 and 200),
  source_type text not null,
  source_id uuid not null,
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  unique (source_type, source_id)
);
create index ledger_entries_user_created_idx on public.ledger_entries (user_id, created_at desc);

create table public.referral_rewards (
  id uuid primary key default gen_random_uuid(),
  referrer_user_id uuid not null references public.profiles(id) on delete restrict,
  referred_user_id uuid not null unique references public.profiles(id) on delete restrict,
  amount_cents bigint not null check (amount_cents > 0),
  created_at timestamptz not null default now()
);
create index referral_rewards_referrer_created_idx on public.referral_rewards (referrer_user_id, created_at desc);

create table public.card_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  product text not null default 'virtual_debit' check (product = 'virtual_debit'),
  status text not null default 'submitted' check (status in ('submitted', 'under_review', 'partner_required', 'rejected')),
  idempotency_key uuid not null,
  admin_note text check (admin_note is null or char_length(admin_note) <= 500),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);
create index card_applications_created_idx on public.card_applications (created_at desc);
create unique index card_applications_one_open_per_user
  on public.card_applications (user_id)
  where status in ('submitted', 'under_review', 'partner_required');

-- Only an issuer/service integration may create card records. PAN, CVV and full card
-- credentials are deliberately never stored in this table.
create table public.cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  network text not null check (network in ('visa', 'mastercard')),
  last_four text not null check (last_four ~ '^[0-9]{4}$'),
  cardholder_name text not null check (char_length(cardholder_name) between 1 and 100),
  currency text not null default 'USD' check (currency = 'USD'),
  status text not null default 'active' check (status in ('active', 'frozen', 'terminated')),
  spending_limit_cents bigint check (spending_limit_cents is null or spending_limit_cents >= 0),
  controls_supported boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index cards_user_created_idx on public.cards (user_id, created_at desc);

create table public.admin_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted_at timestamptz not null default now(),
  granted_by uuid references auth.users(id) on delete set null
);

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (char_length(action) between 1 and 80),
  entity_type text not null check (char_length(entity_type) between 1 and 80),
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_created_idx on public.audit_logs (created_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.prevent_immutable_record_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'This record is immutable';
end;
$$;

create trigger ledger_entries_immutable
  before update or delete on public.ledger_entries
  for each row execute function public.prevent_immutable_record_mutation();
create trigger audit_logs_immutable
  before update or delete on public.audit_logs
  for each row execute function public.prevent_immutable_record_mutation();
create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger wallets_updated_at
  before update on public.wallets
  for each row execute function public.set_updated_at();
create trigger platform_settings_updated_at
  before update on public.platform_settings
  for each row execute function public.set_updated_at();
create trigger payment_methods_updated_at
  before update on public.payment_methods
  for each row execute function public.set_updated_at();
create trigger cards_updated_at
  before update on public.cards
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_referrer uuid;
  v_full_name text;
  v_code text;
begin
  v_full_name := left(coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), 'Member'), 100);
  v_code := upper(substr(replace(new.id::text, '-', ''), 1, 12));
  if coalesce(btrim(new.raw_user_meta_data ->> 'referral_code'), '') <> '' then
    select p.id into v_referrer
      from public.profiles p
      where p.referral_code = upper(btrim(new.raw_user_meta_data ->> 'referral_code'))
        and p.id <> new.id
      limit 1;
  end if;
  insert into public.profiles (id, full_name, referral_code, referred_by)
    values (new.id, v_full_name, v_code, v_referrer)
    on conflict (id) do nothing;
  insert into public.wallets (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end;
$$;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.admin_members m where m.user_id = auth.uid());
$$;

alter table public.profiles enable row level security;
alter table public.wallets enable row level security;
alter table public.platform_settings enable row level security;
alter table public.payment_methods enable row level security;
alter table public.deposit_requests enable row level security;
alter table public.ledger_entries enable row level security;
alter table public.referral_rewards enable row level security;
alter table public.card_applications enable row level security;
alter table public.cards enable row level security;
alter table public.admin_members enable row level security;
alter table public.audit_logs enable row level security;

create policy profiles_read_own_or_admin on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_platform_admin());
create policy profiles_update_own on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy wallets_read_own_or_admin on public.wallets
  for select to authenticated using (user_id = auth.uid() or public.is_platform_admin());
create policy settings_read_authenticated on public.platform_settings
  for select to authenticated using (true);
create policy payment_methods_read_enabled_or_admin on public.payment_methods
  for select to authenticated using (enabled or public.is_platform_admin());
create policy deposits_read_own_or_admin on public.deposit_requests
  for select to authenticated using (user_id = auth.uid() or public.is_platform_admin());
create policy ledger_read_own_or_admin on public.ledger_entries
  for select to authenticated using (user_id = auth.uid() or public.is_platform_admin());
create policy referral_rewards_read_referrer_or_admin on public.referral_rewards
  for select to authenticated using (referrer_user_id = auth.uid() or public.is_platform_admin());
create policy card_applications_read_own_or_admin on public.card_applications
  for select to authenticated using (user_id = auth.uid() or public.is_platform_admin());
create policy cards_read_own_or_admin on public.cards
  for select to authenticated using (user_id = auth.uid() or public.is_platform_admin());
create policy audit_logs_admin_read on public.audit_logs
  for select to authenticated using (public.is_platform_admin());

revoke all on public.profiles, public.wallets, public.platform_settings, public.payment_methods,
  public.deposit_requests, public.ledger_entries, public.referral_rewards, public.card_applications,
  public.cards, public.admin_members, public.audit_logs from public, anon, authenticated;
grant select on public.profiles, public.wallets, public.platform_settings, public.payment_methods,
  public.deposit_requests, public.ledger_entries, public.referral_rewards, public.card_applications,
  public.cards, public.audit_logs to authenticated;
grant update (full_name, phone) on public.profiles to authenticated;
grant all on public.profiles, public.wallets, public.platform_settings, public.payment_methods,
  public.deposit_requests, public.ledger_entries, public.referral_rewards, public.card_applications,
  public.cards, public.admin_members, public.audit_logs to service_role;

grant usage on schema public to authenticated, service_role;

create or replace function public.submit_deposit(
  p_amount_bdt bigint,
  p_method_code text,
  p_sender_phone text,
  p_transaction_ref text,
  p_idempotency_key uuid
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_profile_status text;
  v_method public.payment_methods%rowtype;
  v_settings public.platform_settings%rowtype;
  v_phone text;
  v_ref text;
  v_gross bigint;
  v_fee bigint;
  v_net bigint;
  v_id uuid;
  v_existing public.deposit_requests%rowtype;
begin
  if v_user is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if p_idempotency_key is null then raise exception 'An idempotency key is required' using errcode = '22023'; end if;
  select p.status into v_profile_status from public.profiles p where p.id = v_user;
  if v_profile_status is distinct from 'active' then raise exception 'This account is not active' using errcode = '42501'; end if;
  if p_amount_bdt is null or p_amount_bdt <= 0 then raise exception 'Enter a valid BDT amount' using errcode = '22023'; end if;
  if p_method_code not in ('bkash', 'nagad') then raise exception 'Unsupported payment method' using errcode = '22023'; end if;
  v_phone := regexp_replace(coalesce(p_sender_phone, ''), '[^0-9]', '', 'g');
  v_ref := upper(btrim(coalesce(p_transaction_ref, '')));
  if char_length(v_phone) < 8 or char_length(v_phone) > 15 then raise exception 'Enter a valid sender phone number' using errcode = '22023'; end if;
  if char_length(v_ref) < 4 or char_length(v_ref) > 120 then raise exception 'Enter a valid payment reference' using errcode = '22023'; end if;

  select * into v_existing from public.deposit_requests d
    where d.user_id = v_user and d.idempotency_key = p_idempotency_key;
  if found then
    if v_existing.amount_bdt <> p_amount_bdt or v_existing.method_code <> p_method_code
      or v_existing.sender_phone <> v_phone or v_existing.transaction_ref <> v_ref then
      raise exception 'Idempotency key was already used for a different request' using errcode = '22023';
    end if;
    return v_existing.id;
  end if;

  select * into v_method from public.payment_methods m where m.code = p_method_code and m.enabled;
  if not found or nullif(btrim(v_method.receiver_account), '') is null or nullif(btrim(v_method.receiver_name), '') is null then
    raise exception 'This payment method is not configured yet' using errcode = '55000';
  end if;
  select * into v_settings from public.platform_settings s where s.id = 1;
  if not found or v_settings.bdt_per_usd is null then
    raise exception 'The exchange rate has not been configured yet' using errcode = '55000';
  end if;
  if p_amount_bdt < v_settings.min_deposit_bdt or p_amount_bdt > v_settings.max_deposit_bdt then
    raise exception 'Amount is outside the allowed deposit limits' using errcode = '22023';
  end if;
  v_gross := floor(p_amount_bdt::numeric * 100 / v_settings.bdt_per_usd)::bigint;
  v_fee := floor(v_gross::numeric * v_settings.conversion_fee_bps / 10000)::bigint;
  v_net := v_gross - v_fee;
  if v_net <= 0 then raise exception 'Deposit amount is too small after fees' using errcode = '22023'; end if;

  insert into public.deposit_requests (
    user_id, amount_bdt, method_code, sender_phone, transaction_ref,
    rate_bdt_per_usd, fee_bps, gross_usd_cents, fee_usd_cents, net_usd_cents, idempotency_key
  ) values (
    v_user, p_amount_bdt, p_method_code, v_phone, v_ref,
    v_settings.bdt_per_usd, v_settings.conversion_fee_bps, v_gross, v_fee, v_net, p_idempotency_key
  ) on conflict (user_id, idempotency_key) do nothing returning id into v_id;
  if v_id is null then
    select * into v_existing from public.deposit_requests d
      where d.user_id = v_user and d.idempotency_key = p_idempotency_key;
    if v_existing.amount_bdt <> p_amount_bdt or v_existing.method_code <> p_method_code
      or v_existing.sender_phone <> v_phone or v_existing.transaction_ref <> v_ref then
      raise exception 'Idempotency key was already used for a different request' using errcode = '22023';
    end if;
    return v_existing.id;
  end if;
  return v_id;
end;
$$;

create or replace function public.review_deposit(p_deposit_id uuid, p_decision text, p_admin_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
  v_deposit public.deposit_requests%rowtype;
  v_balance bigint;
  v_referrer uuid;
  v_reward_id uuid;
  v_reward_cents integer;
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if p_decision not in ('approved', 'rejected') then raise exception 'Decision must be approved or rejected' using errcode = '22023'; end if;
  if p_admin_note is not null and char_length(p_admin_note) > 500 then raise exception 'Note is too long' using errcode = '22023'; end if;
  select * into v_deposit from public.deposit_requests d where d.id = p_deposit_id for update;
  if not found then raise exception 'Deposit request not found' using errcode = 'P0002'; end if;
  if v_deposit.status <> 'pending' then
    return jsonb_build_object('id', v_deposit.id, 'status', v_deposit.status, 'already_processed', true);
  end if;

  update public.deposit_requests d set
    status = p_decision,
    admin_note = nullif(btrim(p_admin_note), ''),
    reviewed_by = v_admin,
    reviewed_at = now()
  where d.id = p_deposit_id;

  if p_decision = 'approved' then
    update public.wallets w set balance_cents = w.balance_cents + v_deposit.net_usd_cents
      where w.user_id = v_deposit.user_id returning w.balance_cents into v_balance;
    if not found then raise exception 'Wallet is unavailable' using errcode = 'P0002'; end if;
    insert into public.ledger_entries (
      user_id, entry_type, amount_cents, balance_after_cents, description,
      source_type, source_id, idempotency_key
    ) values (
      v_deposit.user_id, 'deposit', v_deposit.net_usd_cents, v_balance,
      'Verified ' || initcap(v_deposit.method_code) || ' deposit',
      'deposit', v_deposit.id, 'deposit:' || v_deposit.id::text
    );

    select p.referred_by into v_referrer from public.profiles p where p.id = v_deposit.user_id;
    select s.referral_reward_cents into v_reward_cents from public.platform_settings s where s.id = 1;
    if v_referrer is not null and coalesce(v_reward_cents, 0) > 0 then
      insert into public.referral_rewards (referrer_user_id, referred_user_id, amount_cents)
        values (v_referrer, v_deposit.user_id, v_reward_cents)
        on conflict (referred_user_id) do nothing returning id into v_reward_id;
      if v_reward_id is not null then
        update public.wallets w set balance_cents = w.balance_cents + v_reward_cents
          where w.user_id = v_referrer returning w.balance_cents into v_balance;
        if not found then raise exception 'Referrer wallet is unavailable' using errcode = 'P0002'; end if;
        insert into public.ledger_entries (
          user_id, entry_type, amount_cents, balance_after_cents, description,
          source_type, source_id, idempotency_key
        ) values (
          v_referrer, 'referral_reward', v_reward_cents, v_balance, 'Referral reward',
          'referral_reward', v_reward_id, 'referral:' || v_reward_id::text
        );
      end if;
    end if;
  end if;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  values (v_admin, 'deposit.' || p_decision, 'deposit', v_deposit.id,
    jsonb_build_object('user_id', v_deposit.user_id, 'amount_bdt', v_deposit.amount_bdt,
      'net_usd_cents', v_deposit.net_usd_cents, 'note', nullif(btrim(p_admin_note), '')));
  return jsonb_build_object('id', v_deposit.id, 'status', p_decision, 'already_processed', false);
end;
$$;

create or replace function public.update_platform_settings(
  p_bdt_per_usd numeric,
  p_conversion_fee_bps integer,
  p_min_deposit_bdt bigint,
  p_max_deposit_bdt bigint,
  p_referral_reward_cents integer
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if p_bdt_per_usd is not null and (p_bdt_per_usd <= 0 or p_bdt_per_usd > 100000) then raise exception 'Exchange rate is out of range' using errcode = '22023'; end if;
  if p_conversion_fee_bps is null or p_conversion_fee_bps not between 0 and 5000 then raise exception 'Fee must be between zero and fifty percent' using errcode = '22023'; end if;
  if p_min_deposit_bdt is null or p_max_deposit_bdt is null or p_min_deposit_bdt <= 0 or p_max_deposit_bdt < p_min_deposit_bdt or p_max_deposit_bdt > 100000000 then raise exception 'Deposit limits are invalid' using errcode = '22023'; end if;
  if p_referral_reward_cents is null or p_referral_reward_cents not between 0 and 1000000 then raise exception 'Referral reward is out of range' using errcode = '22023'; end if;
  update public.platform_settings set
    bdt_per_usd = p_bdt_per_usd,
    conversion_fee_bps = p_conversion_fee_bps,
    min_deposit_bdt = p_min_deposit_bdt,
    max_deposit_bdt = p_max_deposit_bdt,
    referral_reward_cents = p_referral_reward_cents,
    updated_by = v_admin
  where id = 1;
  insert into public.audit_logs (actor_id, action, entity_type, metadata)
    values (v_admin, 'settings.updated', 'platform_settings', jsonb_build_object(
      'bdt_per_usd', p_bdt_per_usd, 'conversion_fee_bps', p_conversion_fee_bps,
      'min_deposit_bdt', p_min_deposit_bdt, 'max_deposit_bdt', p_max_deposit_bdt,
      'referral_reward_cents', p_referral_reward_cents));
end;
$$;

create or replace function public.update_payment_method(
  p_code text,
  p_display_name text,
  p_receiver_name text,
  p_receiver_account text,
  p_instructions text,
  p_enabled boolean
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
  v_account text := regexp_replace(coalesce(p_receiver_account, ''), '[^0-9+]', '', 'g');
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if p_code not in ('bkash', 'nagad') then raise exception 'Unsupported payment method' using errcode = '22023'; end if;
  if char_length(coalesce(btrim(p_display_name), '')) not between 2 and 40 then raise exception 'Enter a valid display name' using errcode = '22023'; end if;
  if p_enabled and (char_length(coalesce(btrim(p_receiver_name), '')) < 2 or char_length(v_account) not between 8 and 20) then
    raise exception 'A verified receiving name and account number are required before enabling deposits' using errcode = '22023';
  end if;
  if p_instructions is not null and char_length(p_instructions) > 500 then raise exception 'Instructions are too long' using errcode = '22023'; end if;
  update public.payment_methods set
    display_name = btrim(p_display_name),
    receiver_name = nullif(btrim(p_receiver_name), ''),
    receiver_account = nullif(v_account, ''),
    instructions = coalesce(btrim(p_instructions), ''),
    enabled = coalesce(p_enabled, false)
  where code = p_code;
  if not found then raise exception 'Payment method not found' using errcode = 'P0002'; end if;
  insert into public.audit_logs (actor_id, action, entity_type, metadata)
    values (v_admin, 'payment_method.updated', 'payment_method', jsonb_build_object('code', p_code, 'enabled', p_enabled));
end;
$$;

create or replace function public.admin_set_user_status(p_user_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if p_status not in ('active', 'suspended') then raise exception 'Invalid account status' using errcode = '22023'; end if;
  if p_user_id = v_admin and p_status = 'suspended' then raise exception 'You cannot suspend your own account' using errcode = '22023'; end if;
  update public.profiles set status = p_status where id = p_user_id;
  if not found then raise exception 'User not found' using errcode = 'P0002'; end if;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
    values (v_admin, 'user.status_updated', 'user', p_user_id, jsonb_build_object('status', p_status));
end;
$$;

create or replace function public.request_virtual_card(p_idempotency_key uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
  v_existing uuid;
begin
  if v_user is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if p_idempotency_key is null then raise exception 'An idempotency key is required' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles p where p.id = v_user and p.status = 'active') then raise exception 'This account is not active' using errcode = '42501'; end if;
  select c.id into v_existing from public.card_applications c
    where c.user_id = v_user and c.status in ('submitted', 'under_review', 'partner_required') limit 1;
  if v_existing is not null then return v_existing; end if;
  insert into public.card_applications (user_id, idempotency_key)
    values (v_user, p_idempotency_key)
    on conflict (user_id, idempotency_key) do nothing
    returning id into v_id;
  if v_id is not null then return v_id; end if;
  select c.id into v_id from public.card_applications c where c.user_id = v_user and c.idempotency_key = p_idempotency_key;
  if v_id is null then
    select c.id into v_id from public.card_applications c
      where c.user_id = v_user and c.status in ('submitted', 'under_review', 'partner_required') limit 1;
  end if;
  return v_id;
end;
$$;

create or replace function public.admin_review_card_application(p_application_id uuid, p_status text, p_admin_note text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
  v_old_status text;
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  if p_status not in ('under_review', 'partner_required', 'rejected') then raise exception 'Invalid application status' using errcode = '22023'; end if;
  if p_admin_note is not null and char_length(p_admin_note) > 500 then raise exception 'Note is too long' using errcode = '22023'; end if;
  select c.status into v_old_status from public.card_applications c where c.id = p_application_id for update;
  if not found then raise exception 'Card application not found' using errcode = 'P0002'; end if;
  if v_old_status = 'rejected' then raise exception 'A rejected application cannot be reopened' using errcode = '22023'; end if;
  update public.card_applications set status = p_status, admin_note = nullif(btrim(p_admin_note), ''), reviewed_by = v_admin, reviewed_at = now()
    where id = p_application_id;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
    values (v_admin, 'card_application.reviewed', 'card_application', p_application_id,
      jsonb_build_object('from', v_old_status, 'to', p_status));
end;
$$;

create or replace function public.my_referral_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_code text;
  v_count bigint;
  v_earned bigint;
begin
  if v_user is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  select p.referral_code into v_code from public.profiles p where p.id = v_user;
  select count(*) into v_count from public.profiles p where p.referred_by = v_user;
  select coalesce(sum(r.amount_cents), 0) into v_earned from public.referral_rewards r where r.referrer_user_id = v_user;
  return jsonb_build_object('referral_code', v_code, 'referral_count', v_count, 'earned_cents', v_earned);
end;
$$;

create or replace function public.admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_platform_admin() then raise exception 'Administrator access required' using errcode = '42501'; end if;
  return jsonb_build_object(
    'total_users', (select count(*) from public.profiles),
    'active_users', (select count(*) from public.profiles where status = 'active'),
    'suspended_users', (select count(*) from public.profiles where status = 'suspended'),
    'pending_deposits', (select count(*) from public.deposit_requests where status = 'pending'),
    'approved_deposits_today', (select count(*) from public.deposit_requests where status = 'approved' and reviewed_at >= date_trunc('day', now())),
    'deposits_volume_30d_cents', (select coalesce(sum(net_usd_cents), 0) from public.deposit_requests where status = 'approved' and reviewed_at >= now() - interval '30 days'),
    'fees_30d_cents', (select coalesce(sum(fee_usd_cents), 0) from public.deposit_requests where status = 'approved' and reviewed_at >= now() - interval '30 days'),
    'wallet_liability_cents', (select coalesce(sum(balance_cents), 0) from public.wallets),
    'card_applications_open', (select count(*) from public.card_applications where status in ('submitted', 'under_review', 'partner_required')),
    'generated_at', now()
  );
end;
$$;

create or replace function public.admin_list_users(p_search text default null, p_limit integer default 100, p_offset integer default 0)
returns table (
  id uuid, email text, full_name text, phone text, status text, referral_code text,
  created_at timestamptz, balance_cents bigint
)
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select p.id, u.email::text, p.full_name, p.phone, p.status, p.referral_code, p.created_at,
    coalesce(w.balance_cents, 0)::bigint
  from public.profiles p
  join auth.users u on u.id = p.id
  left join public.wallets w on w.user_id = p.id
  where public.is_platform_admin()
    and (nullif(btrim(p_search), '') is null or u.email ilike '%' || btrim(p_search) || '%' or p.full_name ilike '%' || btrim(p_search) || '%')
  order by p.created_at desc
  limit greatest(1, least(coalesce(p_limit, 100), 100))
  offset greatest(coalesce(p_offset, 0), 0);
$$;

create or replace function public.admin_list_deposits(p_status text default null, p_limit integer default 100)
returns table (
  id uuid, user_id uuid, user_email text, user_name text, amount_bdt bigint, method_code text,
  sender_phone text, transaction_ref text, rate_bdt_per_usd numeric, fee_bps integer,
  gross_usd_cents bigint, fee_usd_cents bigint, net_usd_cents bigint, status text,
  admin_note text, created_at timestamptz, reviewed_at timestamptz, reviewed_by uuid
)
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select d.id, d.user_id, u.email::text, p.full_name, d.amount_bdt, d.method_code,
    d.sender_phone, d.transaction_ref, d.rate_bdt_per_usd, d.fee_bps,
    d.gross_usd_cents, d.fee_usd_cents, d.net_usd_cents, d.status,
    d.admin_note, d.created_at, d.reviewed_at, d.reviewed_by
  from public.deposit_requests d
  join auth.users u on u.id = d.user_id
  join public.profiles p on p.id = d.user_id
  where public.is_platform_admin() and (p_status is null or d.status = p_status)
  order by case when d.status = 'pending' then 0 else 1 end, d.created_at desc
  limit greatest(1, least(coalesce(p_limit, 100), 100));
$$;

create or replace function public.admin_list_ledger(p_limit integer default 100)
returns table (
  id uuid, user_id uuid, user_email text, user_name text, entry_type text,
  amount_cents bigint, balance_after_cents bigint, description text, created_at timestamptz
)
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select l.id, l.user_id, u.email::text, p.full_name, l.entry_type,
    l.amount_cents, l.balance_after_cents, l.description, l.created_at
  from public.ledger_entries l
  join auth.users u on u.id = l.user_id
  join public.profiles p on p.id = l.user_id
  where public.is_platform_admin()
  order by l.created_at desc
  limit greatest(1, least(coalesce(p_limit, 100), 100));
$$;

-- Lock down tables and function entry points. Authenticated users only receive reads
-- under RLS, profile name/phone updates, and the explicitly granted business RPCs.
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.set_updated_at() from public, anon, authenticated;
revoke all on function public.prevent_immutable_record_mutation() from public, anon, authenticated;
revoke all on function public.is_platform_admin() from public, anon;
grant execute on function public.is_platform_admin() to authenticated, service_role;

revoke all on function public.submit_deposit(bigint, text, text, text, uuid) from public, anon;
revoke all on function public.review_deposit(uuid, text, text) from public, anon;
revoke all on function public.update_platform_settings(numeric, integer, bigint, bigint, integer) from public, anon;
revoke all on function public.update_payment_method(text, text, text, text, text, boolean) from public, anon;
revoke all on function public.admin_set_user_status(uuid, text) from public, anon;
revoke all on function public.request_virtual_card(uuid) from public, anon;
revoke all on function public.admin_review_card_application(uuid, text, text) from public, anon;
revoke all on function public.my_referral_summary() from public, anon;
revoke all on function public.admin_overview() from public, anon;
revoke all on function public.admin_list_users(text, integer, integer) from public, anon;
revoke all on function public.admin_list_deposits(text, integer) from public, anon;
revoke all on function public.admin_list_ledger(integer) from public, anon;

grant execute on function public.submit_deposit(bigint, text, text, text, uuid) to authenticated;
grant execute on function public.review_deposit(uuid, text, text) to authenticated;
grant execute on function public.update_platform_settings(numeric, integer, bigint, bigint, integer) to authenticated;
grant execute on function public.update_payment_method(text, text, text, text, text, boolean) to authenticated;
grant execute on function public.admin_set_user_status(uuid, text) to authenticated;
grant execute on function public.request_virtual_card(uuid) to authenticated;
grant execute on function public.admin_review_card_application(uuid, text, text) to authenticated;
grant execute on function public.my_referral_summary() to authenticated;
grant execute on function public.admin_overview() to authenticated;
grant execute on function public.admin_list_users(text, integer, integer) to authenticated;
grant execute on function public.admin_list_deposits(text, integer) to authenticated;
grant execute on function public.admin_list_ledger(integer) to authenticated;
