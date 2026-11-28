import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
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

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });

  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return json(401, { error: 'Sign in before requesting administrator access.' });

  let body: { adminKey?: unknown };
  try {
    if (Number(request.headers.get('content-length') ?? '0') > 2048) return json(413, { error: 'Request is too large.' });
    body = await request.json();
  } catch {
    return json(400, { error: 'Invalid request body.' });
  }

  const suppliedKey = typeof body.adminKey === 'string' ? body.adminKey : '';
  const expectedKey = Deno.env.get('ADMIN_ACCESS_KEY');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!expectedKey || !supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error('verify-admin is missing required server secrets');
    return json(503, { error: 'Administrator verification is temporarily unavailable.' });
  }
  if (suppliedKey.length < 1 || suppliedKey.length > 256) return json(401, { error: 'Invalid administrator key.' });

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: { user }, error: authError } = await authClient.auth.getUser();
  if (authError || !user) return json(401, { error: 'Your session has expired. Please sign in again.' });

  if (!(await constantTimeEqual(suppliedKey, expectedKey))) {
    return json(401, { error: 'Invalid administrator key.' });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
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
