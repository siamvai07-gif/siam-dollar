import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};
const MAX_BODY_BYTES = 2048;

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

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });

  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return json(401, { error: 'Sign in before requesting administrator access.' });

  let body: unknown;
  try {
    body = await readJson(request);
  } catch (error) {
    if (error instanceof BodyTooLargeError) return json(413, { error: 'Request is too large.' });
    return json(400, { error: 'Invalid request body.' });
  }

  const candidate = body && typeof body === 'object' && 'adminKey' in body
    ? (body as { adminKey?: unknown }).adminKey
    : undefined;
  const suppliedKey = typeof candidate === 'string' ? candidate : '';
  const expectedKey = Deno.env.get('ADMIN_ACCESS_KEY');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!expectedKey || !supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error('verify-admin is missing required server secrets');
    return json(503, { error: 'Administrator verification is temporarily unavailable.' });
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: { user }, error: authError } = await authClient.auth.getUser();
  if (authError || !user) return json(401, { error: 'Your session has expired. Please sign in again.' });

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: profile, error: profileError } = await adminClient
    .from('profiles')
    .select('status')
    .eq('id', user.id)
    .maybeSingle();
  if (profileError || profile?.status !== 'active') {
    return json(403, { error: 'This account cannot access the admin console.' });
  }

  const keyValid = suppliedKey.length >= 1
    && suppliedKey.length <= 256
    && await constantTimeEqual(suppliedKey, expectedKey);
  const clientIp = request.headers.get('cf-connecting-ip')?.trim()
    || request.headers.get('x-real-ip')?.trim()
    || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || 'unknown';
  // The service-role key is a high-entropy server secret; only its HMAC is stored.
  const ipHash = await hmacHex(serviceRoleKey, clientIp.slice(0, 128));
  const { data: throttle, error: throttleError } = await adminClient.rpc('record_admin_access_attempt', {
    p_user_id: user.id,
    p_ip_hash: ipHash,
    p_key_valid: keyValid,
  });
  if (throttleError) {
    console.error('admin access throttle unavailable', throttleError.message);
    return json(503, { error: 'Administrator verification is temporarily unavailable.' });
  }
  if (!throttle?.allowed) {
    if (throttle?.locked) {
      const retryAfterSeconds = Math.max(1, Number(throttle.retry_after_seconds) || 900);
      return json(429, { error: 'Too many invalid attempts. Try again later.', retryAfterSeconds }, {
        'Retry-After': String(retryAfterSeconds),
      });
    }
    const { error: auditError } = await adminClient.from('audit_logs').insert({
      actor_id: user.id,
      action: 'admin.access_denied',
      entity_type: 'admin_session',
      entity_id: user.id,
      metadata: { method: 'master_key' },
    });
    if (auditError) console.error('verify-admin denial audit write failed', auditError.message);
    return json(401, { error: 'Invalid administrator key.' });
  }

  const { error: grantError } = await adminClient
    .from('admin_members')
    .upsert({ user_id: user.id, granted_by: user.id }, { onConflict: 'user_id' });
  if (grantError) {
    console.error('verify-admin could not grant administrator membership', grantError.message);
    return json(500, { error: 'Administrator access could not be saved. Please try again.' });
  }

  const { error: auditError } = await adminClient.from('audit_logs').insert({
    actor_id: user.id,
    action: 'admin.access_verified',
    entity_type: 'admin_session',
    entity_id: user.id,
    metadata: { method: 'master_key' },
  });
  if (auditError) console.error('verify-admin audit write failed', auditError.message);

  return json(200, { ok: true, admin: true });
});
