export type Profile = {
  id: string;
  full_name: string;
  phone: string | null;
  status: 'active' | 'suspended';
  referral_code: string;
  created_at: string;
};

export type Wallet = { balance_cents: number; currency?: string };

export type PlatformSettings = {
  id: number;
  bdt_per_usd: number | null;
  conversion_fee_bps: number;
  min_deposit_bdt: number;
  max_deposit_bdt: number;
  referral_reward_cents: number;
};

export type PaymentMethod = {
  id: string;
  code: 'bkash' | 'nagad';
  display_name: string;
  receiver_name: string | null;
  receiver_account: string | null;
  instructions: string;
  enabled: boolean;
};

export type LedgerEntry = {
  id: string;
  entry_type: string;
  amount_cents: number;
  balance_after_cents: number;
  description: string;
  created_at: string;
};

export type DepositRequest = {
  id: string;
  amount_bdt: number;
  method_code: string;
  net_usd_cents: number;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  admin_note?: string | null;
};

export type CardApplication = {
  id: string;
  user_id: string;
  status: 'submitted' | 'under_review' | 'partner_required' | 'rejected';
  admin_note: string | null;
  created_at: string;
};

export type CardRecord = {
  id: string;
  network: 'visa' | 'mastercard';
  last_four: string;
  cardholder_name: string;
  currency: 'USD';
  status: 'active' | 'frozen' | 'terminated';
  spending_limit_cents: number | null;
  controls_supported: boolean;
  created_at: string;
};

export type AdminOverview = {
  total_users: number;
  active_users: number;
  suspended_users: number;
  pending_deposits: number;
  approved_deposits_today: number;
  deposits_volume_30d_cents: number;
  fees_30d_cents: number;
  wallet_liability_cents: number;
  card_applications_open: number;
};

export type AdminUser = {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  status: 'active' | 'suspended';
  referral_code: string;
  created_at: string;
  balance_cents: number;
};

export type AdminDeposit = {
  id: string;
  user_id: string;
  user_email: string;
  user_name: string;
  amount_bdt: number;
  method_code: string;
  sender_phone: string;
  transaction_ref: string;
  rate_bdt_per_usd: number;
  fee_bps: number;
  gross_usd_cents: number;
  fee_usd_cents: number;
  net_usd_cents: number;
  status: 'pending' | 'approved' | 'rejected';
  admin_note: string | null;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
};

export type AdminLedgerEntry = LedgerEntry & {
  user_id: string;
  user_email: string;
  user_name: string;
};

export type AdminCardApplication = CardApplication & {
  profiles?: { full_name: string } | { full_name: string }[] | null;
};

export type AuditLog = {
  id: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
};

export type ReferralSummary = {
  referral_code: string;
  referral_count: number;
  earned_cents: number;
};
