import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import {
  Activity, ArrowDownLeft, ArrowRight, ArrowUpRight, BadgeCheck, Banknote,
  BarChart3, Check, CheckCircle2, ChevronDown, ChevronRight, Clock3, Copy,
  CreditCard, Eye, EyeOff, FileClock, Fingerprint, Gift, Globe2, Home,
  KeyRound, Landmark, LoaderCircle, LockKeyhole, LogOut, Plus,
  ReceiptText, RefreshCw, Search, ShieldCheck, SlidersHorizontal, Sparkles,
  TriangleAlert, UserRound, UsersRound, Wallet, X,
  type LucideIcon,
} from 'lucide-react';
import { errorMessage, isSupabaseConfigured, supabase } from './lib/supabase';
import { isAdminPath } from './lib/admin-host';
import { adminErrorPayload } from './lib/admin-error';
import { escapeCsvCell } from './lib/csv';
import { quoteDeposit } from './lib/finance';
import type {
  AdminCardApplication, AdminDeposit, AdminLedgerEntry, AdminOverview, AdminUser,
  AuditLog, CardApplication, CardRecord, DepositRequest, LedgerEntry,
  PaymentMethod, PlatformSettings, Profile, ReferralSummary,
} from './types';

type View = 'overview' | 'cards' | 'activity' | 'rewards';
type AuthMode = 'signin' | 'signup' | 'admin';
type Toast = { title: string; body?: string; kind: 'success' | 'error' | 'info' } | null;

type AdminData = {
  overview: AdminOverview | null;
  users: AdminUser[];
  deposits: AdminDeposit[];
  ledger: AdminLedgerEntry[];
  methods: PaymentMethod[];
  applications: AdminCardApplication[];
  audit: AuditLog[];
  settings: PlatformSettings | null;
};

type PaymentMethodFormValues = {
  displayName: string;
  receiverName: string;
  receiverAccount: string;
  instructions: string;
  enabled: boolean;
};

const emptyAdminData: AdminData = {
  overview: null, users: [], deposits: [], ledger: [], methods: [], applications: [], audit: [], settings: null,
};

const navItems: { id: View; label: string; icon: LucideIcon }[] = [
  { id: 'overview', label: 'Overview', icon: Home },
  { id: 'cards', label: 'Virtual card', icon: CreditCard },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'rewards', label: 'Rewards', icon: Gift },
];

const currency = (cents: number | null | undefined) => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format((Number(cents) || 0) / 100);

const taka = (amount: number | null | undefined) => new Intl.NumberFormat('en-BD', {
  style: 'currency', currency: 'BDT', maximumFractionDigits: 0,
}).format(Number(amount) || 0);

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

const dateLabel = (value: string | null | undefined) => {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : dateFormatter.format(date);
};

const initials = (name: string | undefined) => (name || 'S D')
  .trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() || '').join('');

async function readableError(error: unknown) {
  if (error && typeof error === 'object' && 'context' in error) {
    const context = (error as { context?: unknown }).context;
    const payload = await adminErrorPayload(context);
    if (payload?.error || payload?.message) return payload.error || payload.message || 'Request failed.';
  }
  return errorMessage(error);
}

class AdminSessionExpiredError extends Error {}

type AdminFunctionResponse = {
  ok: boolean;
  error?: string;
  token?: string;
  expiresAt?: number;
  retryAfterSeconds?: number;
  data?: unknown;
};

async function invokeAdminFunction(body: Record<string, unknown>): Promise<AdminFunctionResponse> {
  let response: Response;
  try {
    // Keep the admin request same-origin. Vercel proxies this endpoint to the
    // Supabase Edge Function, avoiding browser CORS/preflight failures.
    response = await fetch('/api/verify-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new Error('Could not reach the administrator service. Check your connection and try again.');
  }

  let data: AdminFunctionResponse | null = null;
  try {
    data = await response.json() as AdminFunctionResponse;
  } catch {
    // Handle a proxy/platform error response that is not JSON without leaking
    // request contents such as the administrator key.
  }

  if (!response.ok) {
    if (response.status === 429 && Number(data?.retryAfterSeconds) > 0) {
      const minutes = Math.max(1, Math.ceil(Number(data?.retryAfterSeconds) / 60));
      throw new Error(`Too many invalid attempts. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`);
    }
    if (response.status === 401 && body.action !== 'check') {
      throw new AdminSessionExpiredError(data?.error || 'Admin session expired. Sign in again.');
    }
    if (data?.error) throw new Error(data.error);
    throw new Error(`The administrator service returned HTTP ${response.status}. Please try again.`);
  }

  if (!data?.ok) throw new Error(data?.error || 'Administrator access could not be confirmed. Please try again.');
  return data;
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`brand-lockup${compact ? ' brand-lockup-compact' : ''}`} aria-label="Siam Dollar">
      <div className="brand-mark"><span>S</span><i /></div>
      {!compact && <div className="brand-wordmark"><strong>SIAM</strong><span>DOLLAR</span></div>}
    </div>
  );
}

function Field({
  label, value, onChange, type = 'text', placeholder, autoComplete, inputMode, required = false,
  disabled = false, min, max, step, hint, name,
}: {
  label: string; value: string; onChange: (value: string) => void; type?: string; placeholder?: string;
  autoComplete?: string; inputMode?: 'text' | 'numeric' | 'decimal' | 'tel' | 'email' | 'url' | 'search';
  required?: boolean; disabled?: boolean; min?: number | string; max?: number | string; step?: number | string;
  hint?: string; name?: string;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        name={name}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        inputMode={inputMode}
        required={required}
        disabled={disabled}
        min={min}
        max={max}
        step={step}
      />
      {hint && <small className="field-hint">{hint}</small>}
    </label>
  );
}

function AuthScreen({
  onSignIn, onSignUp, onAdmin, busy, error, message, referralCode, configured,
  mode, onModeChange, adminOnly = false,
}: {
  onSignIn: (email: string, password: string) => Promise<void>;
  onSignUp: (name: string, email: string, password: string, referral: string) => Promise<void>;
  onAdmin?: (key: string) => Promise<void>;
  busy: boolean; error: string; message: string; referralCode: string; configured: boolean;
  mode: AuthMode; onModeChange: (mode: AuthMode) => void; adminOnly?: boolean;
}) {
  const activeMode: AuthMode = adminOnly ? 'admin' : mode;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [adminKey, setAdminKey] = useState('');
  const [referral, setReferral] = useState(referralCode);
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => setReferral(referralCode), [referralCode]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (activeMode === 'admin') {
      if (onAdmin) await onAdmin(adminKey);
      return;
    }
    if (activeMode === 'signup') await onSignUp(name, email, password, referral);
    else await onSignIn(email, password);
  };

  return (
    <div className="auth-page">
      <div className="auth-left">
        <div className="auth-brand"><Brand /></div>
        <div className="auth-copy">
          <div className="eyebrow"><span className="status-dot" />{activeMode === 'admin' ? ' SECURE ADMINISTRATOR PORTAL' : ' A calmer way to move money'}</div>
          <h1>{activeMode === 'admin' ? <>Control with<br /><span>confidence.</span></> : <>Your dollar,<br /><span>in good hands.</span></>}</h1>
          <p>{activeMode === 'admin' ? 'A restricted workspace for deposit reviews, account operations and audit evidence.' : 'One secure place for your USD balance, verified local deposits and every detail that matters.'}</p>
          {activeMode !== 'admin' && <div className="auth-points">
            <div><span className="point-icon"><Fingerprint size={17} /></span><span>Private by design <small>Your balance stays yours.</small></span></div>
            <div><span className="point-icon"><Landmark size={17} /></span><span>Verified deposits <small>Every request is reviewed before credit.</small></span></div>
            <div><span className="point-icon"><Activity size={17} /></span><span>Clear, complete history <small>Every movement leaves a ledger trail.</small></span></div>
          </div>}
        </div>
        <div className="auth-orbit" aria-hidden="true">
          <div className="orbit-ring orbit-ring-one" /><div className="orbit-ring orbit-ring-two" />
          <div className="orbit-core"><div className="orbit-core-inner"><span>$</span><i /></div></div>
          <span className="orbit-node orbit-node-a" /><span className="orbit-node orbit-node-b" />
          <span className="orbit-node orbit-node-c" />
        </div>
        <div className="auth-footer"><span>© {new Date().getFullYear()} SIAM DOLLAR</span><span>Built for clarity. Secured for you.</span></div>
      </div>
      <div className="auth-right">
        <div className="auth-card-wrap">
          <div className="auth-card-head">
            <div className="mobile-auth-brand"><Brand compact /></div>
            <span className="secure-chip"><LockKeyhole size={12} /> ENCRYPTED SESSION</span>
          </div>
          <div className="auth-title">
            <p className="eyebrow">{activeMode === 'admin' ? 'RESTRICTED ACCESS' : 'WELCOME TO SIAM'}</p>
            <h2>{activeMode === 'admin' ? 'Admin sign in' : activeMode === 'signup' ? 'Create your account' : 'Welcome back'}</h2>
            <p>{activeMode === 'admin' ? 'Enter the administrator key to open the control room.' : activeMode === 'signup' ? 'Start with a secure, personal USD wallet.' : 'Sign in to your dollar wallet.'}</p>
          </div>
          {!adminOnly && <div className="auth-tabs" role="tablist" aria-label="Authentication options">
            <button role="tab" aria-selected={activeMode === 'signin'} className={activeMode === 'signin' ? 'active' : ''} onClick={() => onModeChange('signin')} type="button">Sign in</button>
            <button role="tab" aria-selected={activeMode === 'signup'} className={activeMode === 'signup' ? 'active' : ''} onClick={() => onModeChange('signup')} type="button">Create account</button>
            <button role="tab" aria-selected={activeMode === 'admin'} className={activeMode === 'admin' ? 'active' : ''} onClick={() => onModeChange('admin')} type="button"><ShieldCheck size={13} /> Admin</button>
          </div>}
          {error && <div className="inline-alert inline-alert-error"><TriangleAlert size={15} /><span>{error}</span></div>}
          {message && <div className="inline-alert inline-alert-success"><CheckCircle2 size={15} /><span>{message}</span></div>}
          {!configured && <div className="inline-alert inline-alert-warn"><TriangleAlert size={15} /><span>Supabase is not configured for this environment. Add the VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY environment variables to enable sign in.</span></div>}
          <form className="auth-form" onSubmit={submit}>
            {activeMode === 'admin' ? (
              <label className="field">
                <span className="field-label">Administrator key</span>
                <span className="password-wrap">
                  <span className="field-prefix"><KeyRound size={15} /></span>
                  <input type="password" value={adminKey} onChange={(event) => setAdminKey(event.target.value)} placeholder="Enter your admin key" autoComplete="off" maxLength={256} required autoFocus />
                </span>
                <small className="field-hint">Verified by the server; only a short-lived token is held in memory.</small>
              </label>
            ) : <>
              {activeMode === 'signup' && <Field label="Full name" value={name} onChange={setName} placeholder="How should we address you?" autoComplete="name" required />}
              <Field label="Email address" value={email} onChange={setEmail} type="email" placeholder="you@example.com" autoComplete="email" required />
              <label className="field">
                <span className="field-label">Password</span>
                <span className="password-wrap">
                  <input type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={activeMode === 'signup' ? 'At least 8 characters' : 'Your password'} autoComplete={activeMode === 'signup' ? 'new-password' : 'current-password'} minLength={activeMode === 'signup' ? 8 : undefined} required />
                  <button type="button" className="password-toggle" onClick={() => setShowPassword((current) => !current)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button>
                </span>
              </label>
              {activeMode === 'signup' && <Field label="Referral code" value={referral} onChange={setReferral} placeholder="Optional" autoComplete="off" />}
            </>}
            <button className="button button-primary button-full auth-submit" type="submit" disabled={busy || !configured}>
              {busy ? <LoaderCircle size={17} className="spin" /> : activeMode === 'admin' ? <ShieldCheck size={16} /> : activeMode === 'signup' ? <Sparkles size={16} /> : <ArrowRight size={16} />}
              <span>{busy ? (activeMode === 'admin' ? 'Checking key…' : 'Securing your session…') : activeMode === 'admin' ? 'Open Admin Panel' : activeMode === 'signup' ? 'Create secure account' : 'Sign in to wallet'}</span>
            </button>
          </form>
          <div className="auth-assurance"><ShieldCheck size={14} /><span>{activeMode === 'admin' ? 'Admin actions require a server-verified session token' : 'Protected with Supabase Auth and row-level security'}</span></div>
          <div className="auth-legal">{activeMode === 'admin' ? 'The administrator key is checked server-side and never included in the client bundle.' : 'By continuing, you agree to use SIAM DOLLAR responsibly. Deposits stay pending until manually verified.'}</div>
        </div>
      </div>
    </div>
  );
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [initialising, setInitialising] = useState(true);
  const [dataLoading, setDataLoading] = useState(false);
  const [mutationBusy, setMutationBusy] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [balanceCents, setBalanceCents] = useState(0);
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [hasMoreActivity, setHasMoreActivity] = useState(false);
  const [loadingMoreActivity, setLoadingMoreActivity] = useState(false);
  const [deposits, setDeposits] = useState<DepositRequest[]>([]);
  const [cards, setCards] = useState<CardRecord[]>([]);
  const [applications, setApplications] = useState<CardApplication[]>([]);
  const [referralSummary, setReferralSummary] = useState<ReferralSummary | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminAccessToken, setAdminAccessToken] = useState('');
  const [adminTokenExpiresAt, setAdminTokenExpiresAt] = useState<number | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode>('signin');
  const [activeView, setActiveView] = useState<View>('overview');
  const [adminData, setAdminData] = useState<AdminData>(emptyAdminData);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminSearch, setAdminSearch] = useState('');
  const userDataRequestId = useRef(0);
  const userDataOwnerId = useRef<string | null>(null);
  const adminRequestId = useRef(0);
  const [showDeposit, setShowDeposit] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authMessage, setAuthMessage] = useState('');
  const [toast, setToast] = useState<Toast>(null);
  const [balanceHidden, setBalanceHidden] = useState(false);

  const user = session?.user ?? null;
  const isAdminRoute = isAdminPath(window.location.pathname);
  const referralCode = useMemo(() => new URLSearchParams(window.location.search).get('ref')?.toUpperCase() ?? '', []);

  useEffect(() => {
    document.title = isAdminRoute || isAdmin ? 'SIAM DOLLAR Admin · Secure Control Room' : 'SIAM DOLLAR · Your dollar wallet';
  }, [isAdmin, isAdminRoute]);

  const notify = useCallback((title: string, kind: NonNullable<Toast>['kind'] = 'success', body?: string) => {
    setToast({ title, kind, body });
    window.setTimeout(() => setToast(null), 4200);
  }, []);

  const refreshUserData = useCallback(async (userId: string) => {
    if (isAdminRoute) return;
    const requestId = ++userDataRequestId.current;
    if (userDataOwnerId.current !== userId) {
      userDataOwnerId.current = userId;
      setProfile(null);
      setBalanceCents(0);
      setSettings(null);
      setMethods([]);
      setEntries([]);
      setHasMoreActivity(false);
      setDeposits([]);
      setCards([]);
      setApplications([]);
      setReferralSummary(null);
    }
    setLoadingMoreActivity(false);
    setDataLoading(true);
    try {
      const [profileResult, walletResult, settingsResult, methodsResult, entriesResult, depositsResult, cardsResult, applicationsResult, referralResult] = await Promise.all([
        supabase.from('profiles').select('id,full_name,phone,status,referral_code,created_at').eq('id', userId).maybeSingle(),
        supabase.from('wallets').select('balance_cents').eq('user_id', userId).maybeSingle(),
        supabase.from('platform_settings').select('id,bdt_per_usd,conversion_fee_bps,min_deposit_bdt,max_deposit_bdt,referral_reward_cents').eq('id', 1).maybeSingle(),
        supabase.from('payment_methods').select('id,code,display_name,receiver_name,receiver_account,instructions,enabled').eq('enabled', true).order('display_name'),
        supabase.from('ledger_entries').select('id,entry_type,amount_cents,balance_after_cents,description,created_at').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(60),
        supabase.from('deposit_requests').select('id,amount_bdt,method_code,net_usd_cents,status,created_at,admin_note').order('created_at', { ascending: false }).limit(60),
        supabase.from('cards').select('id,network,last_four,cardholder_name,currency,status,spending_limit_cents,controls_supported,created_at').order('created_at', { ascending: false }),
        supabase.from('card_applications').select('id,user_id,status,admin_note,created_at').eq('user_id', userId).order('created_at', { ascending: false }),
        supabase.rpc('my_referral_summary'),
      ]);
      const failedQueries = [
        { name: 'profile', error: profileResult.error },
        { name: 'wallet', error: walletResult.error },
        { name: 'platform settings', error: settingsResult.error },
        { name: 'payment methods', error: methodsResult.error },
        { name: 'ledger', error: entriesResult.error },
        { name: 'deposits', error: depositsResult.error },
        { name: 'cards', error: cardsResult.error },
        { name: 'card applications', error: applicationsResult.error },
        { name: 'referral summary', error: referralResult.error },
      ].filter((result) => result.error);
      if (failedQueries.length) {
        const detail = await readableError(failedQueries[0].error);
        throw new Error(`Could not refresh ${failedQueries.map(({ name }) => name).join(', ')}. ${detail}`);
      }
      if (!profileResult.data) throw new Error('Your wallet profile could not be found. Refresh the page or sign in again.');
      if (requestId !== userDataRequestId.current || userDataOwnerId.current !== userId) return;

      setProfile(profileResult.data as Profile);
      setBalanceCents(Number(walletResult.data?.balance_cents) || 0);
      setSettings((settingsResult.data as PlatformSettings | null) ?? null);
      setMethods((methodsResult.data || []) as PaymentMethod[]);
      setEntries((entriesResult.data || []) as LedgerEntry[]);
      setHasMoreActivity((entriesResult.data || []).length === 60);
      setDeposits((depositsResult.data || []) as DepositRequest[]);
      setCards((cardsResult.data || []) as CardRecord[]);
      setApplications((applicationsResult.data || []) as CardApplication[]);
      setReferralSummary((referralResult.data as ReferralSummary | null) ?? null);
    } catch (error) {
      if (requestId === userDataRequestId.current && userDataOwnerId.current === userId) {
        notify('Wallet could not be refreshed', 'error', await readableError(error));
      }
    } finally {
      if (requestId === userDataRequestId.current) setDataLoading(false);
    }
  }, [isAdminRoute, notify]);

  const loadMoreActivity = useCallback(async () => {
    const cursor = entries.at(-1);
    const userId = user?.id;
    if (!userId || !cursor || !hasMoreActivity || loadingMoreActivity) return;
    const requestId = userDataRequestId.current;
    setLoadingMoreActivity(true);
    try {
      const { data, error } = await supabase.from('ledger_entries')
        .select('id,entry_type,amount_cents,balance_after_cents,description,created_at')
        .or(`created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(60);
      if (error) throw error;
      if (requestId !== userDataRequestId.current || user?.id !== userId) return;
      const page = (data || []) as LedgerEntry[];
      setEntries((current) => [...current, ...page.filter((entry) => !current.some((existing) => existing.id === entry.id))]);
      setHasMoreActivity(page.length === 60);
    } catch (error) {
      if (requestId === userDataRequestId.current && user?.id === userId) {
        notify('Could not load more activity', 'error', await readableError(error));
      }
    } finally {
      if (requestId === userDataRequestId.current) setLoadingMoreActivity(false);
    }
  }, [entries, hasMoreActivity, loadingMoreActivity, notify, user?.id]);

  const resetAdminSession = useCallback(() => {
    adminRequestId.current += 1;
    setAdminLoading(false);
    setAdminAccessToken('');
    setAdminTokenExpiresAt(null);
    setIsAdmin(false);
    setAdminData(emptyAdminData);
    setAdminSearch('');
  }, []);

  const expireAdminSession = useCallback(() => {
    resetAdminSession();
    setAuthMode('admin');
    setAuthError('Your administrator session expired. Enter the key again to continue.');
    setAuthMessage('');
    notify('Admin session expired', 'info', 'Sign in again to continue reviewing the platform.');
  }, [notify, resetAdminSession]);

  const refreshAdminData = useCallback(async (search: string | null = null, token = adminAccessToken) => {
    if (!token) return;
    const requestId = ++adminRequestId.current;
    setAdminLoading(true);
    try {
      const response = await invokeAdminFunction({ action: 'data', adminToken: token, search: search || '' });
      if (requestId !== adminRequestId.current || token !== adminAccessToken) return;
      const data = response.data as AdminData | null;
      if (!data || typeof data !== 'object') throw new Error('Admin data could not be loaded. Please try again.');
      setAdminData({
        overview: (data.overview as AdminOverview | null) ?? null,
        users: Array.isArray(data.users) ? data.users as AdminUser[] : [],
        deposits: Array.isArray(data.deposits) ? data.deposits as AdminDeposit[] : [],
        ledger: Array.isArray(data.ledger) ? data.ledger as AdminLedgerEntry[] : [],
        methods: Array.isArray(data.methods) ? data.methods as PaymentMethod[] : [],
        applications: Array.isArray(data.applications) ? data.applications as AdminCardApplication[] : [],
        audit: Array.isArray(data.audit) ? data.audit as AuditLog[] : [],
        settings: (data.settings as PlatformSettings | null) ?? null,
      });
    } catch (error) {
      if (requestId === adminRequestId.current) {
        if (error instanceof AdminSessionExpiredError) expireAdminSession();
        else notify('Admin data could not be loaded', 'error', await readableError(error));
      }
    } finally {
      if (requestId === adminRequestId.current) setAdminLoading(false);
    }
  }, [adminAccessToken, expireAdminSession, notify]);

  useEffect(() => {
    let mounted = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (mounted) {
        setSession(data.session);
        setInitialising(false);
      }
    }).catch(() => {
      if (mounted) setInitialising(false);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setAuthError('');
      setAuthMessage('');
    });
    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!user) {
      userDataRequestId.current += 1;
      userDataOwnerId.current = null;
      setProfile(null);
      setBalanceCents(0);
      setSettings(null);
      setMethods([]);
      setEntries([]);
      setHasMoreActivity(false);
      setLoadingMoreActivity(false);
      setDeposits([]);
      setCards([]);
      setApplications([]);
      setReferralSummary(null);
      setActiveView('overview');
      setDataLoading(false);
      return;
    }
    void refreshUserData(user.id);
  }, [user?.id, refreshUserData]);

  useEffect(() => {
    if (isAdmin && adminAccessToken) void refreshAdminData(adminSearch || null, adminAccessToken);
  }, [isAdmin, adminAccessToken, refreshAdminData]);

  useEffect(() => {
    if (!isAdmin || !adminTokenExpiresAt) return;
    const delay = adminTokenExpiresAt * 1000 - Date.now();
    if (delay <= 0) {
      expireAdminSession();
      return;
    }
    const timer = window.setTimeout(expireAdminSession, delay);
    return () => window.clearTimeout(timer);
  }, [adminTokenExpiresAt, expireAdminSession, isAdmin]);

  const signIn = async (email: string, password: string) => {
    setAuthBusy(true); setAuthError(''); setAuthMessage('');
    try {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) throw error;
      setAuthMessage('Signed in securely. Your wallet is loading.');
    } catch (error) {
      setAuthError(await readableError(error));
    } finally { setAuthBusy(false); }
  };

  const signUp = async (name: string, email: string, password: string, code: string) => {
    setAuthBusy(true); setAuthError(''); setAuthMessage('');
    try {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { full_name: name.trim(), referral_code: code.trim().toUpperCase() || null },
        },
      });
      if (error) throw error;
      if (data.session) setAuthMessage('Your account is ready. Welcome to SIAM DOLLAR.');
      else setAuthMessage('Account created. You can now sign in.');
    } catch (error) {
      setAuthError(await readableError(error));
    } finally { setAuthBusy(false); }
  };

  const verifyAdmin = async (key: string) => {
    setAuthBusy(true); setAuthError(''); setAuthMessage('');
    try {
      const normalizedKey = key.trim();
      if (!normalizedKey) throw new Error('Enter the administrator key to continue.');
      const response = await invokeAdminFunction({ action: 'check', adminKey: normalizedKey });
      if (!response.token || !Number.isFinite(response.expiresAt)) {
        throw new Error('Administrator access could not be confirmed. Please try again.');
      }
      adminRequestId.current += 1;
      setAdminAccessToken(response.token);
      setAdminTokenExpiresAt(response.expiresAt!);
      setAdminSearch('');
      setAuthMode('admin');
      setIsAdmin(true);
      setAuthMessage('Administrator access verified.');
      notify('Admin access verified', 'success', 'Your control room is ready.');
    } catch (error) {
      setAuthError(await readableError(error));
    } finally { setAuthBusy(false); }
  };

  const signOut = async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      notify('Signed out securely', 'success');
    } catch (error) {
      notify('Sign out failed', 'error', await readableError(error));
    }
  };

  const clearAdminAccess = () => {
    resetAdminSession();
    setAuthError('');
    setAuthMessage('');
    notify('Admin access closed', 'info');
  };

  const submitDeposit = async (amountBdt: number, methodCode: string, senderPhone: string, transactionRef: string) => {
    setMutationBusy(true);
    try {
      const { error } = await supabase.rpc('submit_deposit', {
        p_amount_bdt: amountBdt,
        p_method_code: methodCode,
        p_sender_phone: senderPhone,
        p_transaction_ref: transactionRef,
        p_idempotency_key: crypto.randomUUID(),
      });
      if (error) throw error;
      setShowDeposit(false);
      notify('Deposit request received', 'success', 'Your wallet will be credited only after payment verification.');
      if (user) void refreshUserData(user.id);
    } catch (error) {
      notify('Deposit could not be submitted', 'error', await readableError(error));
    } finally { setMutationBusy(false); }
  };

  const submitCardApplication = async () => {
    setMutationBusy(true);
    try {
      const { error } = await supabase.rpc('request_virtual_card', { p_idempotency_key: crypto.randomUUID() });
      if (error) throw error;
      notify('Card application received', 'success', 'An administrator will review it; issuance still requires a connected card partner.');
      if (user) void refreshUserData(user.id);
    } catch (error) {
      notify('Card request could not be sent', 'error', await readableError(error));
    } finally { setMutationBusy(false); }
  };

  const updateProfile = async (name: string, phone: string) => {
    if (!user) return false;
    setMutationBusy(true);
    try {
      const { error } = await supabase.from('profiles').update({ full_name: name.trim(), phone: phone.trim() || null }).eq('id', user.id);
      if (error) throw error;
      await refreshUserData(user.id);
      setShowProfile(false);
      notify('Profile saved', 'success');
      return true;
    } catch (error) {
      notify('Profile could not be saved', 'error', await readableError(error));
      return false;
    } finally { setMutationBusy(false); }
  };

  const adminRpc = async (name: string, args: Record<string, unknown>, successText: string) => {
    setMutationBusy(true);
    try {
      if (!adminAccessToken) throw new AdminSessionExpiredError('Admin session expired. Sign in again.');
      await invokeAdminFunction({ action: 'rpc', adminToken: adminAccessToken, name, args });
      notify(successText, 'success');
      await refreshAdminData(adminSearch || null, adminAccessToken);
      return true;
    } catch (error) {
      if (error instanceof AdminSessionExpiredError) expireAdminSession();
      else notify('Action could not be completed', 'error', await readableError(error));
      return false;
    } finally { setMutationBusy(false); }
  };

  const handleAdminSearchChange = useCallback((value: string) => {
    setAdminSearch(value);
    void refreshAdminData(value || null, adminAccessToken);
  }, [adminAccessToken, refreshAdminData]);

  if (initialising) return <LoadingScreen admin={isAdminRoute} />;
  if (!user && !isAdmin && !isAdminRoute) {
    return (
      <>
        <AuthScreen
          onSignIn={signIn} onSignUp={signUp} onAdmin={verifyAdmin} busy={authBusy}
          error={authError} message={authMessage} referralCode={referralCode} configured={isSupabaseConfigured}
          mode={authMode} onModeChange={setAuthMode}
        />
        {toast && <ToastMessage toast={toast} onClose={() => setToast(null)} />}
      </>
    );
  }

  const firstName = profile?.full_name?.trim().split(/\s+/)[0] || user?.email?.split('@')[0] || 'there';
  const changeView = (view: View) => setActiveView(view);

  if (isAdminRoute || isAdmin) {
    if (!isAdmin) return (
      <>
        <AuthScreen
          onSignIn={signIn} onSignUp={signUp} onAdmin={verifyAdmin}
          busy={authBusy} error={authError} message={authMessage} referralCode={referralCode}
          configured={isSupabaseConfigured} mode={authMode} onModeChange={setAuthMode} adminOnly
        />
        {toast && <ToastMessage toast={toast} onClose={() => setToast(null)} />}
      </>
    );
    return (
      <>
        <div className="app-shell admin-route-shell">
          <aside className="sidebar">
            <div className="sidebar-brand"><Brand /></div>
            <div className="workspace-label"><span className="workspace-indicator" /> SECURE ADMIN</div>
            <div className="sidebar-bottom">
              <div className="sidebar-security"><div className="security-icon"><Fingerprint size={16} /></div><div><strong>Admin workspace</strong><span>Server-verified · audited</span></div><BadgeCheck size={14} /></div>
              <div className="account-button admin-route-account"><span className="avatar">{initials('Administrator')}</span><span className="account-text"><strong>Administrator</strong><small>Short-lived session token</small></span></div>
              <button className="signout-button" onClick={clearAdminAccess}><LogOut size={15} /> Close admin session</button>
            </div>
          </aside>
          <div className="app-main">
            <header className="topbar">
              <div className="mobile-brand"><Brand compact /><span>SIAM DOLLAR ADMIN</span></div>
              <div className="topbar-context"><span className="topbar-kicker">RESTRICTED OPERATIONS</span><span className="topbar-title">Admin control room</span></div>
              <div className="topbar-actions"><span className="secure-status"><span className="status-dot" /> SECURE</span><button className="admin-topbar-signout" onClick={clearAdminAccess}><LogOut size={14} /> Close session</button></div>
            </header>
            {adminLoading && <div className="refresh-line"><span /></div>}
            <main className="page-content">
              <AdminView
                data={adminData} loading={adminLoading} busy={mutationBusy} onReload={() => void refreshAdminData(adminSearch || null)}
                search={adminSearch} onSearchChange={handleAdminSearchChange}
                onRpc={adminRpc} onExport={() => exportLedger(adminData.ledger)}
              />
            </main>
            <footer className="app-footer"><span>SIAM DOLLAR ADMIN</span><span><LockKeyhole size={12} /> Server-verified, private, audited.</span></footer>
          </div>
        </div>
        {toast && <ToastMessage toast={toast} onClose={() => setToast(null)} />}
      </>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand"><Brand /></div>
        <div className="workspace-label"><span className="workspace-indicator" /> PERSONAL WALLET</div>
        <nav className="side-nav" aria-label="Main navigation">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button key={id} className={`nav-item${activeView === id ? ' active' : ''}`} onClick={() => changeView(id)}>
              <Icon size={18} strokeWidth={1.8} /><span>{label}</span>{id === 'activity' && deposits.some((item) => item.status === 'pending') && <i className="nav-ping" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-security"><div className="security-icon"><Fingerprint size={16} /></div><div><strong>Protected wallet</strong><span>RLS secured · USD ledger</span></div><BadgeCheck size={14} /></div>
          <button className="account-button" onClick={() => setShowProfile(true)}>
            <span className="avatar">{initials(profile?.full_name)}</span>
            <span className="account-text"><strong>{profile?.full_name || 'Your profile'}</strong><small>{user?.email}</small></span>
            <ChevronDown size={15} />
          </button>
          <button className="signout-button" onClick={() => void signOut()}><LogOut size={15} /> Sign out</button>
        </div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <div className="mobile-brand"><Brand compact /><span>SIAM DOLLAR</span></div>
          <div className="topbar-context"><span className="topbar-kicker">YOUR MONEY, IN FOCUS</span><span className="topbar-title">{activeView === 'overview' ? 'Wallet overview' : activeView === 'cards' ? 'Virtual card' : activeView === 'activity' ? 'Activity' : 'Rewards'}</span></div>
          <div className="topbar-actions">
            <span className="secure-status"><span className="status-dot" /> SECURE</span>
            <button className="topbar-profile" onClick={() => setShowProfile(true)} aria-label="Open profile"><span className="avatar avatar-small">{initials(profile?.full_name)}</span><ChevronDown size={14} /></button>
          </div>
        </header>

        {profile?.status === 'suspended' && <div className="suspended-banner"><TriangleAlert size={16} /><span>Your account is restricted. Contact support before submitting new requests.</span></div>}
        {dataLoading && <div className="refresh-line"><span /></div>}
        <main className="page-content">
          {activeView === 'overview' && <OverviewView
            user={user!} firstName={firstName} balanceCents={balanceCents} balanceHidden={balanceHidden}
            setBalanceHidden={setBalanceHidden} settings={settings} entries={entries} deposits={deposits}
            dataLoading={dataLoading} onAddMoney={() => setShowDeposit(true)} onView={(view) => changeView(view)}
          />}
          {activeView === 'cards' && <CardsView cards={cards} applications={applications} busy={mutationBusy} onRequest={() => void submitCardApplication()} />}
          {activeView === 'activity' && <ActivityView entries={entries} deposits={deposits} hasMore={hasMoreActivity} loadingMore={loadingMoreActivity} onLoadMore={() => void loadMoreActivity()} />}
          {activeView === 'rewards' && <RewardsView summary={referralSummary} settings={settings} />}
        </main>
        <footer className="app-footer"><span>SIAM DOLLAR</span><span><LockKeyhole size={12} /> Private, audited, yours.</span></footer>
      </div>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        {navItems.map(({ id, label, icon: Icon }) => (
          <button key={id} className={activeView === id ? 'active' : ''} onClick={() => changeView(id)} aria-label={label}>
            <Icon size={19} strokeWidth={1.9} /><span>{label === 'Virtual card' ? 'Card' : label === 'Overview' ? 'Home' : label}</span>
          </button>
        ))}
      </nav>

      {showDeposit && <DepositModal methods={methods} settings={settings} busy={mutationBusy} onClose={() => setShowDeposit(false)} onSubmit={submitDeposit} />}
      {showProfile && <ProfileModal user={user!} profile={profile} busy={mutationBusy} onClose={() => setShowProfile(false)} onSave={updateProfile} onSignOut={() => void signOut()} />}
      {toast && <ToastMessage toast={toast} onClose={() => setToast(null)} />}
    </div>
  );
}

function LoadingScreen({ admin = false }: { admin?: boolean }) {
  return <div className="loading-screen"><Brand /><div className="loading-ring"><LoaderCircle size={24} className="spin" /></div><span>{admin ? 'Verifying administrator access…' : 'Opening your secure wallet…'}</span></div>;
}

function OverviewView({
  user, firstName, balanceCents, balanceHidden, setBalanceHidden, settings, entries, deposits,
  dataLoading, onAddMoney, onView,
}: {
  user: User; firstName: string; balanceCents: number; balanceHidden: boolean; setBalanceHidden: (value: boolean) => void;
  settings: PlatformSettings | null; entries: LedgerEntry[]; deposits: DepositRequest[]; dataLoading: boolean;
  onAddMoney: () => void; onView: (view: View) => void;
}) {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const recent = entries.slice(0, 5);
  const pending = deposits.filter((item) => item.status === 'pending').length;
  const chartPoints = [...entries].slice(0, 10).reverse().map((item) => Number(item.balance_after_cents));
  const chartPath = useMemo(() => {
    if (chartPoints.length < 2) return '';
    const min = Math.min(...chartPoints);
    const max = Math.max(...chartPoints);
    const spread = max - min || 1;
    return chartPoints.map((value, index) => `${index === 0 ? 'M' : 'L'} ${(index / (chartPoints.length - 1)) * 100} ${36 - ((value - min) / spread) * 30}`).join(' ');
  }, [chartPoints.join(',')]);

  return (
    <>
      <section className="page-heading">
        <div><p className="eyebrow">{new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()).toUpperCase()}</p><h1>{greeting}, <span>{firstName}.</span></h1><p className="page-subtitle">Your wallet, thoughtfully in one place.</p></div>
        <button className="button button-primary heading-action" onClick={onAddMoney}><Plus size={17} /> Add money</button>
      </section>

      <section className="dashboard-hero-grid">
        <article className="balance-card">
          <div className="balance-card-glow" />
          <div className="balance-card-top">
            <div className="balance-card-label"><span className="mini-brand">S</span><div><span>AVAILABLE BALANCE</span><strong>Personal USD wallet</strong></div></div>
            <button className="icon-button balance-toggle" onClick={() => setBalanceHidden(!balanceHidden)} aria-label={balanceHidden ? 'Show balance' : 'Hide balance'}>{balanceHidden ? <Eye size={17} /> : <EyeOff size={17} />}</button>
          </div>
          <div className="balance-amount-row"><span className="balance-currency">USD</span><strong>{balanceHidden ? '••••••' : currency(balanceCents)}</strong><span className="balance-dot" /></div>
          <div className="balance-chart-wrap">
            {chartPath ? <svg className="balance-chart" viewBox="0 0 100 40" preserveAspectRatio="none" aria-label="Recent balance trend"><path d={`${chartPath} L 100 40 L 0 40 Z`} className="chart-fill" /><path d={chartPath} className="chart-line" /></svg> : <div className="chart-placeholder"><span /><span /><span /><span /><span /><span /><span /><span /></div>}
          </div>
          <div className="balance-card-bottom"><span><span className="live-led" /> BALANCE HELD IN USD</span><span>ACCOUNT · {user.id.slice(0, 4).toUpperCase()}</span></div>
          <div className="balance-watermark" aria-hidden="true">$</div>
        </article>

        <article className="rate-card">
          <div className="rate-card-top"><span className="rate-icon"><Globe2 size={17} /></span><span className="rate-label">PLATFORM EXCHANGE</span><span className="rate-menu"><MoreIcon /></span></div>
          <div className="rate-value">{settings?.bdt_per_usd ? <><span>1 USD</span><ArrowRight size={15} /><strong>{new Intl.NumberFormat('en-BD', { maximumFractionDigits: 2 }).format(settings.bdt_per_usd)} BDT</strong></> : <strong className="rate-unset">Rate not set</strong>}</div>
          <p className="rate-caption">{settings?.bdt_per_usd ? `Conversion fee ${(settings.conversion_fee_bps / 100).toFixed(2)}% · Confirmed at request time` : 'Deposits stay paused until an administrator sets the exchange rate.'}</p>
          <div className="rate-divider" />
          <div className="rate-meta"><span>Minimum deposit</span><strong>{settings ? taka(settings.min_deposit_bdt) : '—'}</strong></div>
          <button className="rate-cta" onClick={onAddMoney}>See deposit options <ArrowRight size={15} /></button>
        </article>
      </section>

      <section className="quick-actions">
        <button className="quick-action" onClick={onAddMoney}><span className="quick-action-icon lime"><ArrowDownLeft size={18} /></span><span><strong>Add money</strong><small>From bKash or Nagad</small></span><ChevronRight size={16} /></button>
        <button className="quick-action" onClick={() => onView('cards')}><span className="quick-action-icon violet"><CreditCard size={18} /></span><span><strong>Virtual card</strong><small>Issuer-ready application</small></span><ChevronRight size={16} /></button>
        <button className="quick-action" onClick={() => onView('rewards')}><span className="quick-action-icon amber"><Gift size={18} /></span><span><strong>Refer & earn</strong><small>Invite someone you trust</small></span><ChevronRight size={16} /></button>
      </section>

      <section className="overview-lower-grid">
        <div className="panel activity-panel">
          <div className="section-heading"><div><p className="eyebrow">YOUR LEDGER</p><h2>Recent activity</h2></div><button className="text-button" onClick={() => onView('activity')}>View all <ArrowRight size={14} /></button></div>
          {recent.length ? <div className="activity-list">{recent.map((entry) => <LedgerRow key={entry.id} entry={entry} />)}</div> : <EmptyState icon={ReceiptText} title={dataLoading ? 'Loading ledger' : 'Nothing moved yet'} body={dataLoading ? 'Your latest wallet activity is on its way.' : 'Once your first deposit is verified, every movement will appear here.'} />}
        </div>
        <div className="panel deposit-panel">
          <div className="section-heading"><div><p className="eyebrow">DEPOSIT STATUS</p><h2>Your requests</h2></div><span className="count-badge">{deposits.length}</span></div>
          {deposits.length ? <div className="deposit-list">{deposits.slice(0, 4).map((deposit) => <DepositRow key={deposit.id} deposit={deposit} />)}</div> : <EmptyState icon={Banknote} title="No requests yet" body="Your deposit requests will be listed here until they are verified." />}
          {pending > 0 && <div className="pending-hint"><Clock3 size={14} /><span>{pending} request{pending === 1 ? '' : 's'} waiting for verification. Your balance has not changed.</span></div>}
        </div>
      </section>
    </>
  );
}

function MoreIcon() { return <span className="dots-icon"><i /><i /><i /></span>; }

function LedgerRow({ entry, compact = false }: { entry: LedgerEntry | AdminLedgerEntry; compact?: boolean }) {
  const positive = entry.amount_cents > 0;
  const Icon = entry.entry_type === 'deposit' ? ArrowDownLeft : entry.entry_type === 'referral_reward' ? Gift : ArrowUpRight;
  return (
    <div className={`activity-row${compact ? ' activity-row-compact' : ''}`}>
      <span className={`activity-icon ${positive ? 'positive' : 'negative'}`}><Icon size={17} /></span>
      <span className="activity-main"><strong>{entry.description}</strong><small>{dateLabel(entry.created_at)}{('user_email' in entry && entry.user_email) ? ` · ${entry.user_email}` : ''}</small></span>
      <span className={`activity-amount ${positive ? 'is-positive' : ''}`}>{positive ? '+' : '−'}{currency(Math.abs(entry.amount_cents))}</span>
    </div>
  );
}

function DepositRow({ deposit, detail = false }: { deposit: DepositRequest | AdminDeposit; detail?: boolean }) {
  return (
    <div className="deposit-row">
      <span className={`deposit-method-icon ${deposit.method_code}`}><Banknote size={16} /></span>
      <span className="deposit-row-main"><strong>{deposit.method_code === 'bkash' ? 'bKash' : 'Nagad'} deposit</strong><small>{dateLabel(deposit.created_at)}{detail ? ` · ${taka(deposit.amount_bdt)}` : ''}</small></span>
      <span className="deposit-row-side"><strong>{currency(deposit.net_usd_cents)}</strong><StatusBadge status={deposit.status} /></span>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  return <span className={`status-badge status-${status}`}><i />{status.replaceAll('_', ' ')}</span>;
}

function EmptyState({ icon: Icon, title, body }: { icon: LucideIcon; title: string; body: string }) {
  return <div className="empty-state"><div className="empty-icon"><Icon size={19} /></div><strong>{title}</strong><p>{body}</p></div>;
}

function ActivityView({ entries, deposits, hasMore, loadingMore, onLoadMore }: { entries: LedgerEntry[]; deposits: DepositRequest[]; hasMore: boolean; loadingMore: boolean; onLoadMore: () => void }) {
  const allEntries = [...entries].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
  return (
    <>
      <section className="page-heading"><div><p className="eyebrow">A CLEAR RECORD</p><h1>Activity <span>& ledger.</span></h1><p className="page-subtitle">Every posted wallet movement, plus the status of every deposit request.</p></div></section>
      <div className="activity-summary-strip"><div><span>POSTED ENTRIES</span><strong>{entries.length}</strong></div><div><span>DEPOSIT REQUESTS</span><strong>{deposits.length}</strong></div><div><span>PENDING REVIEW</span><strong>{deposits.filter((item) => item.status === 'pending').length}</strong></div></div>
      <div className="panel page-panel"><div className="section-heading"><div><p className="eyebrow">IMMUTABLE WALLET LEDGER</p><h2>Wallet movements</h2></div><span className="muted-caption">Newest first</span></div>
        {allEntries.length ? <><div className="activity-list activity-list-full">{allEntries.map((entry) => <LedgerRow key={entry.id} entry={entry} />)}</div>{hasMore && <button className="button button-secondary button-small load-more-button" onClick={onLoadMore} disabled={loadingMore}>{loadingMore ? <LoaderCircle size={14} className="spin" /> : <ChevronDown size={14} />}{loadingMore ? 'Loading entries…' : 'Load earlier entries'}</button>}</> : <EmptyState icon={ReceiptText} title="Your ledger is clear" body="Once a deposit is verified, the immutable entry will appear here." />}
      </div>
      <div className="panel page-panel"><div className="section-heading"><div><p className="eyebrow">PAYMENT VERIFICATION</p><h2>Deposit requests</h2></div><span className="muted-caption">A request is not a balance credit</span></div>
        {deposits.length ? <div className="deposit-list deposit-list-full">{deposits.map((deposit) => <div key={deposit.id}><DepositRow deposit={deposit} detail /><div className="deposit-extra"><span>Request ID <code>{deposit.id.slice(0, 8).toUpperCase()}</code></span>{deposit.admin_note && <span>Admin note: {deposit.admin_note}</span>}{deposit.status === 'pending' && <span>Funds are pending manual verification.</span>}</div></div>)}</div> : <EmptyState icon={Clock3} title="No deposit requests" body="Submitted bKash and Nagad requests will remain visible here while under review." />}
      </div>
    </>
  );
}

function CardsView({ cards, applications, busy, onRequest }: { cards: CardRecord[]; applications: CardApplication[]; busy: boolean; onRequest: () => void }) {
  const openApplication = applications.find((application) => ['submitted', 'under_review', 'partner_required'].includes(application.status));
  return (
    <>
      <section className="page-heading"><div><p className="eyebrow">ISSUER-READY BY DESIGN</p><h1>Your virtual <span>card.</span></h1><p className="page-subtitle">A secure card experience, with issuing-partner controls kept honest.</p></div></section>
      {cards.length ? <div className="issued-card-grid">{cards.map((card) => <article className="issued-card" key={card.id}>
        <div className="issued-card-top"><Brand compact /><span className="issued-card-network">{card.network.toUpperCase()}</span></div>
        <div className="issued-card-number">•••• &nbsp;•••• &nbsp;•••• &nbsp;{card.last_four}</div>
        <div className="issued-card-bottom"><div><small>CARDHOLDER</small><strong>{card.cardholder_name}</strong></div><div><small>WALLET</small><strong>{card.currency}</strong></div><StatusBadge status={card.status} /></div>
        <div className="card-control-note"><ShieldCheck size={15} /> {card.controls_supported ? 'Controls are provided by your issuer.' : 'Freeze and spend controls are not exposed until your issuer supports them.'}</div>
      </article>)}</div> : <div className="card-feature-grid">
        <article className="virtual-card-art">
          <div className="card-art-glow" /><div className="virtual-card-top"><Brand compact /><span className="virtual-card-label">VIRTUAL · USD</span></div>
          <div className="card-chip"><span /><i /><b /></div>
          <div className="card-art-copy"><span>SIAM DOLLAR</span><strong>A card that moves<br />at your pace.</strong></div>
          <div className="card-art-bottom"><span>NETWORK ASSIGNED BY ISSUER</span><span className="network-orbs"><i /><i /></span></div>
          <div className="card-art-lines" />
        </article>
        <article className="panel card-readiness-panel">
          <span className="readiness-icon"><CreditCard size={19} /></span><p className="eyebrow">ISSUING PARTNER</p><h2>Ready for the next connection.</h2>
          <p className="readiness-copy">Your application is handled securely. A Visa or Mastercard can only be issued after a regulated card partner is connected; this wallet does not invent or store card credentials.</p>
          <div className="readiness-list"><div><span><Check size={14} /></span> Partner-ready card schema</div><div><span><Check size={14} /></span> Card numbers and CVV never stored</div><div><span className="readiness-muted"><Clock3 size={14} /></span> Freeze and spend controls unlock when supported</div></div>
          {openApplication ? <div className="application-status"><div><span className="eyebrow">APPLICATION STATUS</span><StatusBadge status={openApplication.status} /></div><small>{openApplication.admin_note || (openApplication.status === 'partner_required' ? 'An issuing partner connection is required before this card can be issued.' : 'Your request is in the review queue.')}</small></div> : <button className="button button-primary button-full" onClick={onRequest} disabled={busy}><CreditCard size={16} />{busy ? 'Sending request…' : 'Request a virtual card'}</button>}
          <p className="card-disclaimer"><LockKeyhole size={12} /> No card is active until an issuer provisions it.</p>
        </article>
      </div>}
      {cards.length > 0 && <div className="panel card-control-panel"><div className="section-heading"><div><p className="eyebrow">SPENDING CONTROLS</p><h2>Card settings</h2></div><span className="status-badge status-partner_required"><i /> Issuer dependent</span></div><p className="card-controls-explainer">Freeze, unfreeze and spend-limit actions are only available once your card issuer exposes a secure control API. SIAM DOLLAR will never report a local setting as an issuer-enforced lock.</p></div>}
    </>
  );
}

function RewardsView({ summary, settings }: { summary: ReferralSummary | null; settings: PlatformSettings | null }) {
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const [copyError, setCopyError] = useState('');
  const code = summary?.referral_code || '';
  const inviteLink = `${window.location.origin}/?ref=${encodeURIComponent(code)}`;
  const copyInviteLink = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access unavailable.');
      await navigator.clipboard.writeText(inviteLink);
      setCopied('link');
      setCopyError('');
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setCopied(null);
      setCopyError('Clipboard unavailable. Copy the invite URL manually.');
    }
  };
  const share = async () => {
    if (!navigator.share) {
      await copyInviteLink();
      return;
    }
    try { await navigator.share({ title: 'Join me on SIAM DOLLAR', text: 'A secure USD wallet for clearer money movement.', url: inviteLink }); }
    catch { /* Native share can be dismissed without an error state. */ }
  };
  const copyCode = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access unavailable.');
      await navigator.clipboard.writeText(code);
      setCopied('code');
      setCopyError('');
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setCopied(null);
      setCopyError('Clipboard unavailable. Copy the referral code manually.');
    }
  };
  return (
    <>
      <section className="page-heading"><div><p className="eyebrow">GOOD MONEY TRAVELS</p><h1>Share the <span>good.</span></h1><p className="page-subtitle">Invite someone you trust. Rewards are credited only after their first deposit is verified.</p></div></section>
      <div className="rewards-hero-grid">
        <article className="rewards-hero"><div className="rewards-orb" /><div className="reward-spark"><Sparkles size={18} /></div><p className="eyebrow">YOUR REFERRAL LINK</p><h2>Make room for<br />more good.</h2><p>Share your personal invite. Your friend gets a clear, secure start; your reward arrives after their first verified deposit.</p><div className="invite-code-row"><div><small>YOUR CODE</small><strong>{code || 'Loading…'}</strong></div><button className="icon-button copy-button" onClick={() => void copyCode()} disabled={!code} aria-label="Copy referral code">{copied === 'code' ? <Check size={17} /> : <Copy size={17} />}</button></div><div className="reward-actions"><button className="button button-primary" onClick={() => void share()} disabled={!code}><ArrowRight size={16} />{copied === 'link' ? 'Copied' : 'Share invite'}</button><button className="button button-secondary" onClick={() => void copyCode()} disabled={!code}>{copied === 'code' ? <Check size={15} /> : <Copy size={15} />} Copy code</button></div></article>
        <div className="rewards-side">
          <article className="panel referral-stat-card"><div className="stat-icon violet"><UsersRound size={17} /></div><span className="eyebrow">FRIENDS JOINED</span><strong>{summary?.referral_count ?? '—'}</strong><small>People who signed up with your link</small></article>
          <article className="panel referral-stat-card"><div className="stat-icon lime"><Gift size={17} /></div><span className="eyebrow">REWARDS EARNED</span><strong>{currency(summary?.earned_cents ?? 0)}</strong><small>{settings?.referral_reward_cents ? `${currency(settings.referral_reward_cents)} per first verified deposit` : 'Reward amount is currently set by the platform admin'}</small></article>
          <div className="referral-note"><ShieldCheck size={16} /><span>Referral credit is immutable and never issued for an unverified or rejected payment.</span></div>
        </div>
      </div>
      <div className="panel referral-link-panel"><div className="link-panel-icon"><Globe2 size={17} /></div><div><span className="eyebrow">PERSONAL INVITE LINK</span><strong>{code ? inviteLink : 'Your personal link will appear shortly'}</strong></div><button className="button button-secondary" onClick={() => void copyInviteLink()} disabled={!code}>{copied === 'link' ? <Check size={15} /> : <Copy size={15} />}{copied === 'link' ? 'Copied' : 'Copy link'}</button></div>
      {copyError && <p className="field-hint" role="status">{copyError}</p>}
    </>
  );
}

function DepositModal({ methods, settings, busy, onClose, onSubmit }: {
  methods: PaymentMethod[]; settings: PlatformSettings | null; busy: boolean; onClose: () => void;
  onSubmit: (amount: number, methodCode: string, phone: string, reference: string) => Promise<void>;
}) {
  const [amount, setAmount] = useState('');
  const [methodCode, setMethodCode] = useState(methods[0]?.code || 'bkash');
  const [phone, setPhone] = useState('');
  const [reference, setReference] = useState('');
  const [accountCopied, setAccountCopied] = useState(false);
  const [clipboardUnavailable, setClipboardUnavailable] = useState(false);
  const enabledMethods = methods.filter((method) => method.enabled && method.receiver_account && method.receiver_name);
  const method = enabledMethods.find((item) => item.code === methodCode) || enabledMethods[0];
  const amountNumber = Number(amount);
  const quote = quoteDeposit(amountNumber, settings?.bdt_per_usd, settings?.conversion_fee_bps || 0);
  const estimated = quote?.netCents || 0;
  const canDeposit = Boolean(quote && settings?.bdt_per_usd && enabledMethods.length && amountNumber >= Number(settings.min_deposit_bdt) && amountNumber <= Number(settings.max_deposit_bdt));
  const copyAccount = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access unavailable.');
      await navigator.clipboard.writeText(method?.receiver_account || '');
      setAccountCopied(true);
      setClipboardUnavailable(false);
      window.setTimeout(() => setAccountCopied(false), 1800);
    } catch {
      setAccountCopied(false);
      setClipboardUnavailable(true);
    }
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!method || !canDeposit) return;
    await onSubmit(Math.floor(amountNumber), method.code, phone, reference);
  };
  return (
    <ModalFrame onClose={onClose} wide={false}>
      <div className="modal-heading"><div className="modal-heading-icon"><ArrowDownLeft size={19} /></div><div><p className="eyebrow">BANK INTO YOUR WALLET</p><h2>Add money</h2><p>Transfer via bKash or Nagad. Balance updates after review.</p></div><button className="modal-close" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
      {(!settings?.bdt_per_usd || enabledMethods.length === 0) && <div className="inline-alert inline-alert-warn modal-alert"><TriangleAlert size={16} /><span>{!settings?.bdt_per_usd ? 'Deposits are paused until the platform exchange rate is configured.' : 'No verified receiving account is available yet. Please check back later.'}</span></div>}
      <form className="deposit-form" onSubmit={submit}>
        <Field label="Amount to send (BDT)" value={amount} onChange={setAmount} type="number" inputMode="numeric" placeholder={settings ? `Min ${settings.min_deposit_bdt} BDT` : 'Enter an amount'} min={settings?.min_deposit_bdt || 1} max={settings?.max_deposit_bdt || undefined} step="1" required />
        {settings && <small className="field-hint deposit-limits">Allowed range: {taka(settings.min_deposit_bdt)} — {taka(settings.max_deposit_bdt)}</small>}
        <div className="deposit-methods-label"><span className="field-label">Choose a payment method</span><span>Manual verification</span></div>
        <div className="payment-method-choices">
          {(['bkash', 'nagad'] as const).map((code) => {
            const option = enabledMethods.find((item) => item.code === code);
            return <button key={code} type="button" disabled={!option} className={`payment-choice ${code}${method?.code === code ? ' selected' : ''}${!option ? ' unavailable' : ''}`} onClick={() => setMethodCode(code)}>
              <span className={`payment-choice-logo ${code}`}>{code === 'bkash' ? 'b' : 'N'}</span><span><strong>{code === 'bkash' ? 'bKash' : 'Nagad'}</strong><small>{option ? 'Available' : 'Not configured'}</small></span>{method?.code === code && <CheckCircle2 size={16} />}
            </button>;
          })}
        </div>
        {method && <div className="payment-destination"><div><span className="eyebrow">SEND TO · {method.display_name.toUpperCase()}</span><strong>{method.receiver_account}</strong><small>{method.receiver_name}</small></div><button type="button" className="icon-button" aria-label={accountCopied ? 'Account number copied' : 'Copy account number'} onClick={() => void copyAccount()}>{accountCopied ? <Check size={15} /> : <Copy size={15} />}</button>{method.instructions && <p>{method.instructions}</p>}{clipboardUnavailable && <small className="field-hint">Clipboard unavailable; please copy the account number manually.</small>}</div>}
        <div className="estimate-box"><div><span>Estimated wallet credit</span><strong>{currency(estimated)}</strong></div><small>{settings?.bdt_per_usd ? `Rate ${new Intl.NumberFormat('en-BD', { maximumFractionDigits: 4 }).format(settings.bdt_per_usd)} BDT/USD · ${((settings.conversion_fee_bps || 0) / 100).toFixed(2)}% fee` : 'Waiting for exchange rate'}</small><span className="estimate-shield"><ShieldCheck size={14} /></span></div>
        <div className="deposit-form-grid"><Field label="Sender phone number" value={phone} onChange={setPhone} type="tel" inputMode="tel" placeholder="01XXXXXXXXX" required /><Field label="Payment reference" value={reference} onChange={setReference} placeholder="Transaction ID" required /></div>
        <div className="deposit-trust-note"><LockKeyhole size={14} /><span>Your request remains pending until an administrator verifies the transfer. No balance is credited on submission.</span></div>
        <button className="button button-primary button-full" type="submit" disabled={busy || !canDeposit || !method || !phone || !reference}>{busy ? <LoaderCircle size={16} className="spin" /> : <ArrowRight size={16} />}{busy ? 'Submitting request…' : 'Submit deposit request'}</button>
      </form>
    </ModalFrame>
  );
}

function ProfileModal({ user, profile, busy, onClose, onSave, onSignOut }: {
  user: User; profile: Profile | null; busy: boolean; onClose: () => void;
  onSave: (name: string, phone: string) => Promise<boolean>; onSignOut: () => void;
}) {
  const [name, setName] = useState(profile?.full_name || '');
  const [phone, setPhone] = useState(profile?.phone || '');
  const submit = async (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); await onSave(name, phone); };
  return <ModalFrame onClose={onClose} wide={false}>
    <div className="modal-heading"><div className="modal-heading-icon"><UserRound size={18} /></div><div><p className="eyebrow">ACCOUNT DETAILS</p><h2>Your profile</h2><p>Update the details attached to your wallet.</p></div><button className="modal-close" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
    <form className="profile-form" onSubmit={submit}>
      <div className="profile-email"><span className="field-label">Verified sign-in email</span><strong>{user.email}</strong><small>Email changes are handled through Supabase Auth.</small></div>
      <Field label="Full name" value={name} onChange={setName} autoComplete="name" required />
      <Field label="Phone number" value={phone} onChange={setPhone} type="tel" inputMode="tel" placeholder="Optional" autoComplete="tel" />
      <div className="profile-status-line"><span>Account status</span><StatusBadge status={profile?.status || 'active'} /></div>
      <button className="button button-primary button-full" disabled={busy || !name.trim()}>{busy ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />} Save profile</button>
      <button className="button button-quiet button-full" type="button" onClick={onSignOut}><LogOut size={15} /> Sign out of this device</button>
    </form>
  </ModalFrame>;
}

function ModalFrame({ children, onClose, wide }: { children: React.ReactNode; onClose: () => void; wide: boolean }) {
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className={`modal-card${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true">{children}</section></div>;
}

function AdminView({ data, loading, busy, onReload, search, onSearchChange, onRpc, onExport }: {
  data: AdminData; loading: boolean; busy: boolean; onReload: () => void; search: string;
  onSearchChange: (value: string) => void;
  onRpc: (name: string, args: Record<string, unknown>, successText: string) => Promise<boolean>;
  onExport: () => void;
}) {
  const [tab, setTab] = useState<'operations' | 'users' | 'ledger' | 'settings' | 'audit'>('operations');
  const [userQuery, setUserQuery] = useState(search);
  const [settingsRate, setSettingsRate] = useState('');
  const [settingsFee, setSettingsFee] = useState('0');
  const [settingsMin, setSettingsMin] = useState('500');
  const [settingsMax, setSettingsMax] = useState('500000');
  const [settingsReward, setSettingsReward] = useState('0');
  const [depositReview, setDepositReview] = useState<{ deposit: AdminDeposit; decision: 'approved' | 'rejected' } | null>(null);
  const [applicationNote, setApplicationNote] = useState<Record<string, string>>({});
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    setSettingsRate(data.settings?.bdt_per_usd == null ? '' : String(data.settings.bdt_per_usd));
    setSettingsFee(String((data.settings?.conversion_fee_bps || 0) / 100));
    setSettingsMin(String(data.settings?.min_deposit_bdt || 500));
    setSettingsMax(String(data.settings?.max_deposit_bdt || 500000));
    setSettingsReward(String(((data.settings?.referral_reward_cents || 0) / 100).toFixed(2)));
  }, [data.settings]);

  useEffect(() => {
    if (search !== userQuery) setUserQuery(search);
  }, [search]);

  useEffect(() => {
    if (userQuery === search) return;
    const handle = window.setTimeout(() => onSearchChange(userQuery), 280);
    return () => window.clearTimeout(handle);
  }, [userQuery, search, onSearchChange]);

  const saveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSavingSettings(true);
    await onRpc('update_platform_settings', {
      p_bdt_per_usd: settingsRate.trim() ? Number(settingsRate) : null,
      p_conversion_fee_bps: Math.round(Number(settingsFee) * 100),
      p_min_deposit_bdt: Math.floor(Number(settingsMin)),
      p_max_deposit_bdt: Math.floor(Number(settingsMax)),
      p_referral_reward_cents: Math.round(Number(settingsReward) * 100),
    }, 'Platform settings saved');
    setSavingSettings(false);
  };

  const review = async (event: FormEvent<HTMLFormElement>, note: string) => {
    event.preventDefault();
    if (!depositReview) return;
    const ok = await onRpc('review_deposit', { p_deposit_id: depositReview.deposit.id, p_decision: depositReview.decision, p_admin_note: note.trim() || null }, depositReview.decision === 'approved' ? 'Deposit approved and ledger posted' : 'Deposit rejected');
    if (ok) setDepositReview(null);
  };

  const savePayment = async (event: FormEvent<HTMLFormElement>, method: PaymentMethod, values: PaymentMethodFormValues) => {
    event.preventDefault();
    await onRpc('update_payment_method', {
      p_code: method.code,
      p_display_name: values.displayName,
      p_receiver_name: values.receiverName,
      p_receiver_account: values.receiverAccount,
      p_instructions: values.instructions,
      p_enabled: values.enabled,
    }, `${values.displayName} settings saved`);
  };

  const tabs = [
    { id: 'operations', label: 'Operations', icon: Activity },
    { id: 'users', label: 'Users', icon: UsersRound },
    { id: 'ledger', label: 'Transactions', icon: ReceiptText },
    { id: 'settings', label: 'Configuration', icon: SlidersHorizontal },
    { id: 'audit', label: 'Audit log', icon: FileClock },
  ] as const;
  const overview = data.overview;
  const pendingDeposits = data.deposits.filter((deposit) => deposit.status === 'pending');
  const reviewedDeposits = data.deposits.filter((deposit) => deposit.status !== 'pending')
    .sort((left, right) => new Date(right.reviewed_at || right.created_at).getTime() - new Date(left.reviewed_at || left.created_at).getTime());
  const isReady = Boolean(data.settings?.bdt_per_usd && data.methods.some((method) => method.enabled && method.receiver_account));

  return (
    <>
      <section className="page-heading admin-page-heading">
        <div><p className="eyebrow"><span className="admin-eyebrow-dot" /> MASTER ADMIN · SECURE CONTROL ROOM</p><h1>Platform <span>control.</span></h1><p className="page-subtitle">Operational clarity for every user, deposit and ledger entry.</p></div>
        <div className="admin-heading-actions"><span className={`admin-ready-chip${isReady ? ' ready' : ''}`}><i />{isReady ? 'DEPOSIT RAILS READY' : 'SETUP REQUIRED'}</span><button className="icon-button" onClick={onReload} aria-label="Refresh admin data"><RefreshCw size={16} className={loading ? 'spin' : ''} /></button></div>
      </section>
      <section className="admin-stats-grid">
        <AdminStat label="Total users" value={String(overview?.total_users ?? '—')} icon={UsersRound} sub={`${overview?.active_users ?? 0} active`} />
        <AdminStat label="Pending deposits" value={String(overview?.pending_deposits ?? '—')} icon={Clock3} sub={`${overview?.approved_deposits_today ?? 0} approved today`} accent="amber" />
        <AdminStat label="Wallet liability" value={overview ? currency(overview.wallet_liability_cents) : '—'} icon={Wallet} sub="Aggregate USD balances" accent="violet" />
        <AdminStat label="Fees · 30 days" value={overview ? currency(overview.fees_30d_cents) : '—'} icon={BarChart3} sub={overview ? `${currency(overview.deposits_volume_30d_cents)} verified volume` : 'Verified deposit volume'} accent="lime" />
      </section>
      {!isReady && <div className="admin-setup-banner"><div className="setup-banner-icon"><TriangleAlert size={17} /></div><div><strong>Deposits are safely paused.</strong><span>Set a platform rate and configure a verified bKash or Nagad receiving account in Configuration before accepting requests.</span></div><button className="text-button" onClick={() => setTab('settings')}>Open setup <ArrowRight size={14} /></button></div>}
      <div className="admin-workspace">
        <nav className="admin-tabs" aria-label="Admin sections">
          {tabs.map(({ id, label, icon: Icon }) => <button key={id} onClick={() => setTab(id)} className={tab === id ? 'active' : ''}><Icon size={16} /><span>{label}</span>{id === 'operations' && (overview?.pending_deposits || 0) > 0 && <i className="tab-count">{overview?.pending_deposits}</i>}</button>)}
        </nav>
        {loading && <div className="admin-loading-line"><span /></div>}

        {tab === 'operations' && <div className="admin-tab-content">
          <div className="section-heading admin-section-heading"><div><p className="eyebrow">REVIEW QUEUE</p><h2>Deposit requests</h2></div><span className="muted-caption">Approval writes the wallet and ledger atomically</span></div>
          {pendingDeposits.length ? <div className="admin-deposit-list">{pendingDeposits.map((deposit) => <article key={deposit.id} className="admin-deposit-card">
            <div className="admin-deposit-top"><div className="admin-deposit-person"><span className={`payment-choice-logo ${deposit.method_code}`}>{deposit.method_code === 'bkash' ? 'b' : 'N'}</span><div><strong>{deposit.user_name || 'Wallet member'}</strong><small>{deposit.user_email} · {dateLabel(deposit.created_at)}</small></div></div><StatusBadge status={deposit.status} /></div>
            <div className="admin-deposit-details"><div><small>Sent</small><strong>{taka(deposit.amount_bdt)}</strong></div><div><small>Requested credit</small><strong className="lime-text">{currency(deposit.net_usd_cents)}</strong></div><div><small>Payment reference</small><strong className="mono-text">{deposit.transaction_ref}</strong></div><div><small>Sender</small><strong>{deposit.sender_phone}</strong></div></div>
            <div className="admin-deposit-rate">Quoted {new Intl.NumberFormat('en-BD', { maximumFractionDigits: 4 }).format(deposit.rate_bdt_per_usd)} BDT/USD · fee {(deposit.fee_bps / 100).toFixed(2)}% · gross {currency(deposit.gross_usd_cents)}</div>
            <div className="admin-deposit-actions"><button className="button button-secondary button-small" onClick={() => setDepositReview({ deposit, decision: 'rejected' })} disabled={busy}>Reject</button><button className="button button-primary button-small" onClick={() => setDepositReview({ deposit, decision: 'approved' })} disabled={busy}><Check size={14} /> Verify & approve</button></div>
          </article>)}</div> : <EmptyState icon={CheckCircle2} title="Queue is clear" body="There are no pending deposits. New requests will stay pending until reviewed here." />}
          <div className="section-heading admin-section-heading reviewed-deposits-heading"><div><p className="eyebrow">REVIEW HISTORY</p><h2>Approved & rejected deposits</h2></div><span className="count-badge">{reviewedDeposits.length}</span></div>
          {reviewedDeposits.length ? <div className="table-wrap admin-table-wrap"><table><thead><tr><th>Member</th><th>Submitted</th><th>Status</th><th>Sent</th><th>Wallet credit</th><th>Reference</th><th>Reviewed</th><th>Admin note</th></tr></thead><tbody>{reviewedDeposits.map((deposit) => <tr key={deposit.id}><td><strong>{deposit.user_name || 'Wallet member'}</strong><small>{deposit.user_email}</small></td><td>{dateLabel(deposit.created_at)}</td><td><StatusBadge status={deposit.status} /></td><td>{taka(deposit.amount_bdt)}</td><td className="lime-text">{currency(deposit.net_usd_cents)}</td><td><span className="mono-text">{deposit.transaction_ref}</span></td><td>{dateLabel(deposit.reviewed_at)}</td><td><small>{deposit.admin_note || '—'}</small></td></tr>)}</tbody></table></div> : <div className="admin-empty-line">Approved and rejected deposit decisions will appear here after review.</div>}
          <div className="section-heading admin-section-heading card-queue-heading"><div><p className="eyebrow">ISSUING PARTNER READINESS</p><h2>Card applications</h2></div><span className="count-badge">{overview?.card_applications_open ?? 0}</span></div>
          {data.applications.filter((item) => item.status !== 'rejected').length ? <div className="table-wrap admin-table-wrap"><table><thead><tr><th>Applicant</th><th>Submitted</th><th>Status</th><th>Review</th></tr></thead><tbody>{data.applications.filter((item) => item.status !== 'rejected').map((application) => <tr key={application.id}><td><strong>{(Array.isArray(application.profiles) ? application.profiles[0]?.full_name : application.profiles?.full_name) || 'Wallet member'}</strong><small>{application.user_id.slice(0, 8)}…</small></td><td>{dateLabel(application.created_at)}</td><td><StatusBadge status={application.status} /></td><td><div className="row-actions"><input className="application-note-input" value={applicationNote[application.id] || ''} onChange={(event) => setApplicationNote((current) => ({ ...current, [application.id]: event.target.value }))} placeholder="Admin note" maxLength={500} /><button className="text-button" onClick={() => void onRpc('admin_review_card_application', { p_application_id: application.id, p_status: 'partner_required', p_admin_note: applicationNote[application.id] || null }, 'Application updated')} disabled={busy}>Partner required</button><button className="text-button danger-text" onClick={() => void onRpc('admin_review_card_application', { p_application_id: application.id, p_status: 'rejected', p_admin_note: applicationNote[application.id] || 'Unable to proceed at this time.' }, 'Application rejected')} disabled={busy}>Reject</button></div></td></tr>)}</tbody></table></div> : <div className="admin-empty-line">No card applications yet. This queue does not create cards or represent issuer approval.</div>}
        </div>}

        {tab === 'users' && <div className="admin-tab-content">
          <div className="section-heading admin-section-heading"><div><p className="eyebrow">ACCOUNT MANAGEMENT</p><h2>Users & wallets</h2></div><div className="search-field"><Search size={15} /><input value={userQuery} onChange={(event) => setUserQuery(event.target.value)} placeholder="Search name or email" /><kbd>⌘ K</kbd></div></div>
          <div className="table-wrap"><table><thead><tr><th>Member</th><th>Joined</th><th>Wallet balance</th><th>Referrals</th><th>Status</th><th>Action</th></tr></thead><tbody>{data.users.map((member) => <tr key={member.id}><td><div className="table-member"><span className="avatar avatar-table">{initials(member.full_name)}</span><span><strong>{member.full_name}</strong><small>{member.email}</small></span></div></td><td>{new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(member.created_at))}</td><td className="table-money">{currency(member.balance_cents)}</td><td><code>{member.referral_code}</code></td><td><StatusBadge status={member.status} /></td><td><button className={`text-button ${member.status === 'active' ? 'danger-text' : ''}`} onClick={() => void onRpc('admin_set_user_status', { p_user_id: member.id, p_status: member.status === 'active' ? 'suspended' : 'active' }, member.status === 'active' ? 'User suspended' : 'User reactivated')} disabled={busy}>{member.status === 'active' ? 'Suspend' : 'Reactivate'}</button></td></tr>)}</tbody></table>
            {!data.users.length && <EmptyState icon={UsersRound} title="No users found" body="Try a different name or email address." />}
          </div>
          <p className="admin-footnote"><LockKeyhole size={13} /> Wallet balances are read-only here. Only verified, atomic ledger operations can change them.</p>
        </div>}

        {tab === 'ledger' && <div className="admin-tab-content">
          <div className="section-heading admin-section-heading"><div><p className="eyebrow">FINANCIAL REPORTING</p><h2>Immutable transaction ledger</h2></div><button className="button button-secondary button-small" onClick={onExport} disabled={!data.ledger.length}><ReceiptText size={14} /> Export CSV</button></div>
          <div className="table-wrap"><table><thead><tr><th>Member</th><th>Entry</th><th>Description</th><th>Balance after</th><th>Amount</th><th>Posted</th></tr></thead><tbody>{data.ledger.map((entry) => <tr key={entry.id}><td><strong>{entry.user_name || 'Wallet member'}</strong><small>{entry.user_email}</small></td><td><span className="entry-type">{entry.entry_type.replaceAll('_', ' ')}</span></td><td>{entry.description}</td><td className="table-money">{currency(entry.balance_after_cents)}</td><td className={entry.amount_cents > 0 ? 'lime-text' : 'danger-text'}>{entry.amount_cents > 0 ? '+' : '−'}{currency(Math.abs(entry.amount_cents))}</td><td>{dateLabel(entry.created_at)}</td></tr>)}</tbody></table>
            {!data.ledger.length && <EmptyState icon={ReceiptText} title="No ledger entries yet" body="Verified deposits and rewards will appear here. Unverified requests are excluded." />}
          </div>
        </div>}

        {tab === 'settings' && <div className="admin-tab-content">
          <div className="section-heading admin-section-heading"><div><p className="eyebrow">PLATFORM CONFIGURATION</p><h2>Rates, fees & payment rails</h2></div><span className={`admin-ready-chip${isReady ? ' ready' : ''}`}><i />{isReady ? 'ACTIVE' : 'INCOMPLETE'}</span></div>
          <div className="settings-callout"><ShieldCheck size={17} /><span>Rates are captured on each request. Receiving accounts must be verified by your team before enabling a payment rail.</span></div>
          <form className="panel settings-form" onSubmit={(event) => void saveSettings(event)}>
            <div className="settings-form-head"><span className="settings-icon"><Globe2 size={18} /></span><div><p className="eyebrow">USD CONVERSION</p><h3>Platform rate & fees</h3></div></div>
            <div className="settings-fields-grid">
              <Field label="BDT per USD" value={settingsRate} onChange={setSettingsRate} type="number" inputMode="decimal" placeholder="Leave blank to pause deposits" min="0.0001" max="100000" step="0.0001" hint="1 USD = this many BDT" />
              <Field label="Conversion fee (%)" value={settingsFee} onChange={setSettingsFee} type="number" inputMode="decimal" min="0" max="50" step="0.01" required hint="Captured in the deposit quote" />
              <Field label="Minimum deposit (BDT)" value={settingsMin} onChange={setSettingsMin} type="number" inputMode="numeric" min="1" step="1" required />
              <Field label="Maximum deposit (BDT)" value={settingsMax} onChange={setSettingsMax} type="number" inputMode="numeric" min="1" step="1" required />
              <Field label="Referral reward (USD)" value={settingsReward} onChange={setSettingsReward} type="number" inputMode="decimal" min="0" max="10000" step="0.01" required hint="Credited once after first approved deposit" />
            </div>
            <div className="settings-save-row"><span>Changes are written to the audit log.</span><button className="button button-primary button-small" disabled={busy || savingSettings}>{busy || savingSettings ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />} Save platform settings</button></div>
          </form>
          <div className="section-heading payment-section-heading"><div><p className="eyebrow">LOCAL DEPOSIT METHODS</p><h2>bKash & Nagad</h2></div><span className="muted-caption">No account numbers are prefilled</span></div>
          <div className="payment-admin-grid">{(['bkash', 'nagad'] as const).map((code) => {
            const method = data.methods.find((item) => item.code === code) || { id: code, code, display_name: code === 'bkash' ? 'bKash' : 'Nagad', receiver_name: '', receiver_account: '', instructions: '', enabled: false } as PaymentMethod;
            return <PaymentMethodForm key={code} method={method} busy={busy} onSave={savePayment} />;
          })}</div>
        </div>}

        {tab === 'audit' && <div className="admin-tab-content">
          <div className="section-heading admin-section-heading"><div><p className="eyebrow">CONTROL EVIDENCE</p><h2>Audit trail</h2></div><span className="muted-caption">Append-only · newest first</span></div>
          {data.audit.length ? <div className="audit-list">{data.audit.map((log) => <article className="audit-row" key={log.id}><span className="audit-icon"><Fingerprint size={16} /></span><div className="audit-main"><strong>{log.action.replaceAll('.', ' ').replaceAll('_', ' ')}</strong><small>{log.entity_type}{log.entity_id ? ` · ${log.entity_id.slice(0, 8).toUpperCase()}` : ''} · {dateLabel(log.created_at)}</small></div><code>{log.actor_id?.slice(0, 8).toUpperCase() || 'SYSTEM'}</code></article>)}</div> : <EmptyState icon={FileClock} title="No audit events yet" body="Admin access checks and financial decisions are recorded here." />}
        </div>}
      </div>

      {depositReview && <DepositReviewModal deposit={depositReview.deposit} decision={depositReview.decision} busy={busy} onClose={() => setDepositReview(null)} onSubmit={review} />}
    </>
  );
}

function AdminStat({ label, value, icon: Icon, sub, accent = 'green' }: { label: string; value: string; icon: LucideIcon; sub: string; accent?: string }) {
  return <article className="admin-stat"><div className={`admin-stat-icon ${accent}`}><Icon size={17} /></div><span className="admin-stat-label">{label}</span><strong className="admin-stat-value">{value}</strong><small>{sub}</small></article>;
}

function PaymentMethodForm({ method, busy, onSave }: {
  method: PaymentMethod; busy: boolean;
  onSave: (event: FormEvent<HTMLFormElement>, method: PaymentMethod, values: PaymentMethodFormValues) => Promise<void>;
}) {
  const [displayName, setDisplayName] = useState(method.display_name);
  const [receiverName, setReceiverName] = useState(method.receiver_name || '');
  const [receiverAccount, setReceiverAccount] = useState(method.receiver_account || '');
  const [instructions, setInstructions] = useState(method.instructions || '');
  const [enabled, setEnabled] = useState(method.enabled);

  useEffect(() => {
    setDisplayName(method.display_name);
    setReceiverName(method.receiver_name || '');
    setReceiverAccount(method.receiver_account || '');
    setInstructions(method.instructions || '');
    setEnabled(method.enabled);
  }, [method.display_name, method.receiver_name, method.receiver_account, method.instructions, method.enabled]);

  return <form className="panel payment-admin-card" onSubmit={(event) => void onSave(event, method, {
    displayName, receiverName, receiverAccount, instructions, enabled,
  })}>
    <div className="payment-admin-head"><span className={`payment-choice-logo ${method.code}`}>{method.code === 'bkash' ? 'b' : 'N'}</span><div><strong>{displayName}</strong><small>{enabled ? 'Accepting new requests' : 'Disabled until configured'}</small></div><label className="switch-control"><input type="checkbox" name="enabled" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /><span /><small>Enabled</small></label></div>
    <div className="payment-admin-fields">
      <label className="field"><span className="field-label">Display name</span><input name="display_name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} required minLength={2} maxLength={40} /></label>
      <label className="field"><span className="field-label">Receiving account name</span><input name="receiver_name" value={receiverName} onChange={(event) => setReceiverName(event.target.value)} placeholder="Verified merchant name" /></label>
      <label className="field"><span className="field-label">Receiving account number</span><input name="receiver_account" value={receiverAccount} onChange={(event) => setReceiverAccount(event.target.value)} inputMode="tel" placeholder="Enter your verified number" /></label>
      <label className="field"><span className="field-label">Transfer instructions</span><textarea name="instructions" value={instructions} onChange={(event) => setInstructions(event.target.value)} rows={3} maxLength={500} placeholder="Instructions shown to customers" /></label>
    </div>
    <div className="settings-save-row"><span>Never enable before verifying the destination.</span><button className="button button-secondary button-small" disabled={busy}>{busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />} Save rail</button></div>
  </form>;
}

function DepositReviewModal({ deposit, decision, busy, onClose, onSubmit }: {
  deposit: AdminDeposit; decision: 'approved' | 'rejected'; busy: boolean; onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>, note: string) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  return <ModalFrame onClose={onClose} wide={false}>
    <div className="modal-heading"><div className={`modal-heading-icon ${decision === 'approved' ? '' : 'reject-modal-icon'}`}>{decision === 'approved' ? <CheckCircle2 size={19} /> : <TriangleAlert size={18} />}</div><div><p className="eyebrow">{decision === 'approved' ? 'POST TO LEDGER' : 'REJECT REQUEST'}</p><h2>{decision === 'approved' ? 'Verify this deposit?' : 'Reject this deposit?'}</h2><p>{decision === 'approved' ? 'Approval credits the captured net amount atomically.' : 'A rejected request will not change the wallet balance.'}</p></div><button className="modal-close" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
    <div className="review-summary"><div><small>Member</small><strong>{deposit.user_name || deposit.user_email}</strong></div><div><small>BDT received</small><strong>{taka(deposit.amount_bdt)}</strong></div><div><small>Net wallet credit</small><strong className="lime-text">{currency(deposit.net_usd_cents)}</strong></div><div><small>Reference</small><strong className="mono-text">{deposit.transaction_ref}</strong></div></div>
    <form className="profile-form" onSubmit={(event) => void onSubmit(event, note)}>
      <label className="field"><span className="field-label">Administrator note {decision === 'rejected' && <em>· recommended</em>}</span><textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} maxLength={500} placeholder={decision === 'approved' ? 'Optional verification note' : 'Reason for rejection'} /></label>
      <div className="deposit-trust-note"><LockKeyhole size={14} /><span>{decision === 'approved' ? 'This operation updates the deposit, wallet balance and immutable ledger in one database transaction.' : 'Only the request status and audit record change. The wallet is never credited.'}</span></div>
      <button className={`button ${decision === 'approved' ? 'button-primary' : 'button-danger'} button-full`} disabled={busy}>{busy ? <LoaderCircle size={16} className="spin" /> : decision === 'approved' ? <Check size={16} /> : <X size={16} />}{busy ? 'Processing…' : decision === 'approved' ? 'Approve & credit wallet' : 'Confirm rejection'}</button>
    </form>
  </ModalFrame>;
}

function ToastMessage({ toast, onClose }: { toast: NonNullable<Toast>; onClose: () => void }) {
  const Icon = toast.kind === 'success' ? CheckCircle2 : toast.kind === 'error' ? TriangleAlert : Clock3;
  return <div className={`toast-message toast-${toast.kind}`} role="status"><span className="toast-icon"><Icon size={17} /></span><span><strong>{toast.title}</strong>{toast.body && <small>{toast.body}</small>}</span><button onClick={onClose} aria-label="Dismiss"><X size={15} /></button></div>;
}

function exportLedger(ledger: AdminLedgerEntry[]) {
  if (!ledger.length) return;
  const headers = ['posted_at', 'user_name', 'user_email', 'type', 'description', 'amount_usd', 'balance_after_usd'];
  const rows = ledger.map((entry) => [
    entry.created_at, entry.user_name, entry.user_email, entry.entry_type, entry.description,
    (entry.amount_cents / 100).toFixed(2), (entry.balance_after_cents / 100).toFixed(2),
  ].map(escapeCsvCell).join(','));
  const blob = new Blob([[headers.map(escapeCsvCell).join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `siam-dollar-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default App;
