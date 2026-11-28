import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};
const MAX_BODY_BYTES = 8192;
const ADMIN_RPC_ALLOWLIST = new Set([
  'review_deposit',
  'update_platform_settings',
  'update_payment_method',
  'admin_set_user_status',
  'admin_review_card_application',
]);

class BodyTooLargeError extends Error {}

function json(status: number, body: Record<string, unknown>, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, ...extraHeaders } });
}

async function readJson(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) throw new BodyTooLargeError();

  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new BodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function digest(value: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

async function constantTimeEqual(left: string, right: string) {
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

async function hmacHex(secret: string, value: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value)));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });

  let body: unknown;
  try {
    body = await readJson(request);
  } catch (error) {
    if (error instanceof BodyTooLargeError) return json(413, { error: 'Request is too large.' });
    return json(400, { error: 'Invalid request body.' });
  }
  if (!isRecord(body)) return json(400, { error: 'Invalid request body.' });

  const suppliedKey = typeof body.adminKey === 'string' && body.adminKey.length <= 256 ? body.adminKey : '';
  const action = typeof body.action === 'string' ? body.action : '';
  const expectedKey = Deno.env.get('ADMIN_ACCESS_KEY');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!expectedKey || !supabaseUrl || !serviceRoleKey) {
    console.error('verify-admin is missing required server secrets');
    return json(503, { error: 'Administrator access is temporarily unavailable.' });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const keyValid = suppliedKey.length > 0 && await constantTimeEqual(suppliedKey, expectedKey);
  const clientIp = request.headers.get('cf-connecting-ip')?.trim()
    || request.headers.get('x-real-ip')?.trim()
    || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || 'unknown';
  const ipHash = await hmacHex(serviceRoleKey, clientIp.slice(0, 128));
  const { data: throttle, error: throttleError } = await serviceClient.rpc('record_admin_key_access_attempt', {
    p_ip_hash: ipHash,
    p_key_valid: keyValid,
  });
  if (throttleError) {
    console.error('admin key throttle unavailable', throttleError.message);
    return json(503, { error: 'Administrator access is temporarily unavailable.' });
  }
  if (!throttle?.allowed) {
    if (throttle?.locked) {
      const retryAfterSeconds = Math.max(1, Number(throttle.retry_after_seconds) || 900);
      return json(429, { error: 'Too many invalid attempts. Try again later.', retryAfterSeconds }, {
        'Retry-After': String(retryAfterSeconds),
      });
    }
    const { error: auditError } = await serviceClient.from('audit_logs').insert({
      actor_id: null,
      action: 'admin.access_denied',
      entity_type: 'admin_session',
      metadata: { method: 'master_key' },
    });
    if (auditError) console.error('verify-admin denial audit write failed', auditError.message);
    return json(401, { error: 'Invalid administrator key.' });
  }

  if (action === 'check') {
    const { error: auditError } = await serviceClient.from('audit_logs').insert({
      actor_id: null,
      action: 'admin.access_verified',
      entity_type: 'admin_session',
      metadata: { method: 'master_key' },
    });
    if (auditError) console.error('verify-admin access audit write failed', auditError.message);
    return json(200, { ok: true });
  }

  if (action === 'data') {
    const searchValue = typeof body.search === 'string' ? body.search.trim().slice(0, 120) : '';
    const [overviewResult, usersResult, depositsResult, ledgerResult, methodsResult, applicationsResult, auditResult, settingsResult] = await Promise.all([
      serviceClient.rpc('admin_overview'),
      serviceClient.rpc('admin_list_users', { p_search: searchValue || null, p_limit: 100, p_offset: 0 }),
      serviceClient.rpc('admin_list_deposits', { p_status: null, p_limit: 100 }),
      serviceClient.rpc('admin_list_ledger', { p_limit: 100 }),
      serviceClient.from('payment_methods').select('id,code,display_name,receiver_name,receiver_account,instructions,enabled').order('display_name'),
      serviceClient.from('card_applications').select('id,user_id,status,admin_note,created_at,profiles(full_name)').order('created_at', { ascending: false }).limit(100),
      serviceClient.from('audit_logs').select('id,actor_id,action,entity_type,entity_id,metadata,created_at').order('created_at', { ascending: false }).limit(60),
      serviceClient.from('platform_settings').select('id,bdt_per_usd,conversion_fee_bps,min_deposit_bdt,max_deposit_bdt,referral_reward_cents').eq('id', 1).maybeSingle(),
    ]);
    const queryError = [overviewResult.error, usersResult.error, depositsResult.error, ledgerResult.error,
      methodsResult.error, applicationsResult.error, auditResult.error, settingsResult.error].find(Boolean);
    if (queryError) {
      console.error('verify-admin could not load admin data', queryError.message);
      return json(500, { error: 'Admin data could not be loaded. Please try again.' });
    }
    return json(200, {
      ok: true,
      data: {
        overview: overviewResult.data ?? null,
        users: usersResult.data || [],
        deposits: depositsResult.data || [],
        ledger: ledgerResult.data || [],
        methods: methodsResult.data || [],
        applications: applicationsResult.data || [],
        audit: auditResult.data || [],
        settings: settingsResult.data ?? null,
      },
    });
  }

  if (action === 'rpc') {
    const name = typeof body.name === 'string' ? body.name : '';
    if (!ADMIN_RPC_ALLOWLIST.has(name)) return json(400, { error: 'Unsupported administrator action.' });
    const args = isRecord(body.args) ? body.args : {};
    const { data, error } = await serviceClient.rpc(name, args as never);
    if (error) {
      console.error('verify-admin action failed', name, error.message);
      return json(400, { error: error.message || 'The administrator action could not be completed.' });
    }
    return json(200, { ok: true, data });
  }

  return json(400, { error: 'Unsupported administrator request.' });
});
