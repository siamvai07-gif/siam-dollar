import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

const MAX_BODY_BYTES = 8192;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value);
}

function jsonResponse(status, value) {
  return {
    status,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(value),
  };
}

function parseBody(body) {
  let value = body;
  if (Buffer.isBuffer(value)) value = value.toString('utf8');
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > MAX_BODY_BYTES) {
      return { error: jsonResponse(413, { error: 'Request is too large.' }) };
    }
    try {
      value = JSON.parse(value);
    } catch {
      return { error: jsonResponse(400, { error: 'Invalid request body.' }) };
    }
  }

  if (!isRecord(value)) return { error: jsonResponse(400, { error: 'Invalid request body.' }) };

  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { error: jsonResponse(400, { error: 'Invalid request body.' }) };
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_BODY_BYTES) {
    return { error: jsonResponse(413, { error: 'Request is too large.' }) };
  }

  return { value, serialized };
}

function getClientIp(headers) {
  const forwarded = headers?.['x-forwarded-for'];
  const values = Array.isArray(forwarded) ? forwarded : typeof forwarded === 'string' ? forwarded.split(',') : [];
  // Vercel appends its trusted client address to the rightmost position. Never
  // fall back to an earlier caller-supplied value if that address is malformed.
  const candidate = values.at(-1)?.trim();
  return candidate && isIP(candidate) !== 0 ? candidate : null;
}

export async function forwardAdminRequest({ method, body, headers, env = process.env, fetchImpl = globalThis.fetch }) {
  if (method !== 'POST') {
    return {
      status: 405,
      headers: { 'allow': 'POST', 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: 'Method not allowed.' }),
    };
  }

  const supabaseUrl = env.VITE_SUPABASE_URL?.trim();
  const publishableKey = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  const proxySecret = env.ADMIN_PROXY_HMAC_SECRET?.trim();
  if (!supabaseUrl || !publishableKey || !proxySecret) {
    return jsonResponse(503, { error: 'Administrator service is not configured.' });
  }

  const clientIp = getClientIp(headers);
  if (!clientIp) return jsonResponse(503, { error: 'Administrator sign-in is temporarily unavailable.' });

  const parsedBody = parseBody(body);
  if (parsedBody.error) return parsedBody.error;

  let endpoint;
  try {
    const baseUrl = new URL(supabaseUrl);
    if (baseUrl.protocol !== 'https:') throw new Error('HTTPS is required.');
    endpoint = new URL('/functions/v1/verify-admin', baseUrl.origin).toString();
  } catch {
    return jsonResponse(503, { error: 'Administrator service URL is invalid.' });
  }

  const clientIpTimestamp = String(Math.floor(Date.now() / 1000));
  const clientIpSignature = createHmac('sha256', proxySecret)
    .update(`${clientIpTimestamp}.${clientIp}`)
    .digest('hex');

  try {
    const upstream = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        'content-type': 'application/json',
        'x-admin-client-ip': clientIp,
        'x-admin-client-timestamp': clientIpTimestamp,
        'x-admin-client-signature': clientIpSignature,
      },
      body: parsedBody.serialized,
      cache: 'no-store',
    });
    const responseBody = await upstream.text();
    const responseHeaders = {
      'cache-control': 'no-store',
      'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    };
    const retryAfter = upstream.headers.get('retry-after');
    if (retryAfter) responseHeaders['retry-after'] = retryAfter;

    return { status: upstream.status, headers: responseHeaders, body: responseBody };
  } catch {
    // Do not log request bodies or keys. Return a safe, actionable error instead
    // of leaking a browser-level transport exception.
    return jsonResponse(502, { error: 'The upstream administrator service could not be reached.' });
  }
}

export default async function handler(request, response) {
  const result = await forwardAdminRequest({
    method: request.method,
    body: request.body,
    headers: request.headers,
  });
  response.statusCode = result.status;
  for (const [name, value] of Object.entries(result.headers)) response.setHeader(name, value);
  response.end(result.body);
}
