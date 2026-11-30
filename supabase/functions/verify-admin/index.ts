import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  // Keep in sync with the headers used by the current Supabase JS SDK so
  // browser preflights continue to work after SDK tracing/retry changes.
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-retry-count, traceparent, tracestate, baggage, x-region, x-admin-client-ip, x-admin-client-timestamp, x-admin-client-signature',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Max-Age': '86400',
  'Content-Type': 'application/json',
};
const MAX_BODY_BYTES = 8192;
const ADMIN_SESSION_TTL_SECONDS = 15 * 60;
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

function base64UrlEncode(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

function base64UrlDecode(value: string) {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

type AdminSessionClaims = {
  version: 1;
  scope: 'admin';
  issuedAt: number;
  expiresAt: number;
  nonce: string;
};

async function issueAdminToken(secret: string) {
  const now = Math.floor(Date.now() / 1000);
  const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(18)));
  const claims: AdminSessionClaims = {
    version: 1,
    scope: 'admin',
    issuedAt: now,
    expiresAt: now + ADMIN_SESSION_TTL_SECONDS,
    nonce,
  };
  const encodedClaims = base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims)));
  const signature = await hmacHex(secret, encodedClaims);
  return { token: `${encodedClaims}.${signature}`, expiresAt: claims.expiresAt };
}

async function isValidAdminToken(token: string, secret: string) {
  if (token.length > 2048) return false;
  const [encodedClaims, suppliedSignature, ...extra] = token.split('.');
  if (!encodedClaims || !suppliedSignature || extra.length || !/^[0-9a-f]{64}$/.test(suppliedSignature)) return false;

  const expectedSignature = await hmacHex(secret, encodedClaims);
  if (!await constantTimeEqual(suppliedSignature, expectedSignature)) return false;

  try {
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(encodedClaims))) as Partial<AdminSessionClaims>;
    const now = Math.floor(Date.now() / 1000);
    return claims.version === 1
      && claims.scope === 'admin'
      && Number.isInteger(claims.issuedAt)
      && Number.isInteger(claims.expiresAt)
      && typeof claims.issuedAt === 'number'
      && typeof claims.expiresAt === 'number'
      && claims.issuedAt <= now + 60
      && claims.expiresAt > now
      && claims.expiresAt - claims.issuedAt === ADMIN_SESSION_TTL_SECONDS
      && typeof claims.nonce === 'string'
      && /^[A-Za-z0-9_-]{24}$/.test(claims.nonce);
  } catch {
    return false;
  }
}

async function trustedClientIp(request: Request) {
  const proxyIp = request.headers.get('x-admin-client-ip')?.trim();
  const proxyTimestamp = request.headers.get('x-admin-client-timestamp')?.trim();
  const proxySignature = request.headers.get('x-admin-client-signature')?.trim();
  const hasProxyHeaders = Boolean(proxyIp || proxyTimestamp || proxySignature);

  if (hasProxyHeaders) {
    const proxySecret = Deno.env.get('ADMIN_PROXY_HMAC_SECRET');
    const timestamp = Number(proxyTimestamp);
    const now = Math.floor(Date.now() / 1000);
    if (!proxySecret || !proxyIp || proxyIp.length > 64 || !/^[0-9a-fA-F:.]+$/.test(proxyIp)
      || !proxyTimestamp || !/^\d{10}$/.test(proxyTimestamp) || !Number.isSafeInteger(timestamp)
      || Math.abs(now - timestamp) > 60 || !proxySignature || !/^[0-9a-f]{64}$/.test(proxySignature)) {
      return null;
    }

    const expectedSignature = await hmacHex(proxySecret, `${proxyTimestamp}.${proxyIp}`);
    return await constantTimeEqual(proxySignature, expectedSignature) ? proxyIp : null;
  }

  // Direct browser requests use the address supplied by Supabase's Cloudflare
  // edge. Do not trust caller-controlled X-Forwarded-For or X-Real-IP values.
  const address = request.headers.get('cf-connecting-ip')?.trim();
  if (!address || address.length > 64 || !/^[0-9a-fA-F:.]+$/.test(address)) return null;
  return address;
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

  const action = typeof body.action === 'string' ? body.action : '';
  if (!['check', 'data', 'rpc'].includes(action)) return json(400, { error: 'Unsupported administrator request.' });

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

  if (action === 'check') {
    const clientIp = await trustedClientIp(request);
    if (!clientIp) {
      console.error('trusted client IP header is missing or invalid for admin key verification');
      return json(503, { error: 'Administrator sign-in is temporarily unavailable. Please try again later.' });
    }

    const suppliedKey = typeof body.adminKey === 'string' && body.adminKey.length <= 256 ? body.adminKey : '';
    const keyValid = suppliedKey.length > 0 && await constantTimeEqual(suppliedKey, expectedKey);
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
    if (!keyValid) return json(401, { error: 'Invalid administrator key.' });

    const { error: auditError } = await serviceClient.from('audit_logs').insert({
      actor_id: null,
      action: 'admin.access_verified',
      entity_type: 'admin_session',
      metadata: { method: 'master_key' },
    });
    if (auditError) console.error('verify-admin access audit write failed', auditError.message);
    const adminSession = await issueAdminToken(serviceRoleKey);
    return json(200, { ok: true, ...adminSession });
  }

  if (body.adminKey !== undefined) return json(400, { error: 'The administrator key is accepted only for sign-in.' });
  const suppliedToken = typeof body.adminToken === 'string' ? body.adminToken : '';
  if (!suppliedToken || !await isValidAdminToken(suppliedToken, serviceRoleKey)) {
    return json(401, { error: 'Admin session expired or is invalid. Sign in again.' });
  }

  if (action === 'data') {
    const searchValue = typeof body.search === 'string' ? body.search.trim().slice(0, 120) : '';
    const [overviewResult, usersResult, pendingDepositsResult, approvedDepositsResult, rejectedDepositsResult,
      ledgerResult, methodsResult, applicationsResult, auditResult, settingsResult] = await Promise.all([
      serviceClient.rpc('admin_overview'),
      serviceClient.rpc('admin_list_users', { p_search: searchValue || null, p_limit: 100, p_offset: 0 }),
      serviceClient.rpc('admin_list_deposits', { p_status: 'pending', p_limit: 100 }),
      serviceClient.rpc('admin_list_deposits', { p_status: 'approved', p_limit: 50 }),
      serviceClient.rpc('admin_list_deposits', { p_status: 'rejected', p_limit: 50 }),
      serviceClient.rpc('admin_list_ledger', { p_limit: 100 }),
      serviceClient.from('payment_methods').select('id,code,display_name,receiver_name,receiver_account,instructions,enabled').order('display_name'),
      serviceClient.from('card_applications').select('id,user_id,status,admin_note,created_at,profiles(full_name)').order('created_at', { ascending: false }).limit(100),
      serviceClient.from('audit_logs').select('id,actor_id,action,entity_type,entity_id,metadata,created_at').order('created_at', { ascending: false }).limit(60),
      serviceClient.from('platform_settings').select('id,bdt_per_usd,conversion_fee_bps,min_deposit_bdt,max_deposit_bdt,referral_reward_cents').eq('id', 1).maybeSingle(),
    ]);
    const queryError = [overviewResult.error, usersResult.error, pendingDepositsResult.error,
      approvedDepositsResult.error, rejectedDepositsResult.error, ledgerResult.error, methodsResult.error,
      applicationsResult.error, auditResult.error, settingsResult.error].find(Boolean);
    if (queryError) {
      console.error('verify-admin could not load admin data', queryError.message);
      return json(500, { error: 'Admin data could not be loaded. Please try again.' });
    }
    const reviewedDeposits = [...(approvedDepositsResult.data || []), ...(rejectedDepositsResult.data || [])]
      .sort((left, right) => new Date(right.created_at).getTime() - new Date(left.created_at).getTime());
    return json(200, {
      ok: true,
      data: {
        overview: overviewResult.data ?? null,
        users: usersResult.data || [],
        deposits: [...(pendingDepositsResult.data || []), ...reviewedDeposits],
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
