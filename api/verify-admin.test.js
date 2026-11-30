import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { forwardAdminRequest } from './verify-admin.js';

const env = {
  VITE_SUPABASE_URL: 'https://example.supabase.co',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'publishable-test-key',
  ADMIN_PROXY_HMAC_SECRET: 'proxy-test-secret',
};
const requestHeaders = { 'x-forwarded-for': '198.51.100.4, 203.0.113.7' };

describe('Vercel admin proxy', () => {
  it('forwards a bounded POST to the fixed verify-admin endpoint without logging or echoing secrets', async () => {
    const requestBody = { action: 'check', adminKey: 'test-admin-key' };
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, token: 'session-token' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const result = await forwardAdminRequest({ method: 'POST', body: requestBody, headers: requestHeaders, env, fetchImpl });

    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0][0]).toBe('https://example.supabase.co/functions/v1/verify-admin');
    const [, upstreamRequest] = fetchImpl.mock.calls[0];
    expect(upstreamRequest).toMatchObject({
      method: 'POST',
      headers: { apikey: 'publishable-test-key', 'content-type': 'application/json' },
      body: JSON.stringify(requestBody),
      cache: 'no-store',
    });
    const timestamp = upstreamRequest.headers['x-admin-client-timestamp'];
    expect(upstreamRequest.headers['x-admin-client-ip']).toBe('203.0.113.7');
    expect(upstreamRequest.headers['x-admin-client-signature']).toBe(
      createHmac('sha256', env.ADMIN_PROXY_HMAC_SECRET).update(`${timestamp}.203.0.113.7`).digest('hex'),
    );
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(result.body)).toEqual({ ok: true, token: 'session-token' });
    expect(result.body).not.toContain('test-admin-key');
  });

  it('preserves upstream status and the retry-after header', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: 'Too many invalid attempts.',
      retryAfterSeconds: 900,
    }), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '900' },
    }));

    const result = await forwardAdminRequest({
      method: 'POST', body: { action: 'check' }, headers: requestHeaders, env, fetchImpl,
    });

    expect(result.status).toBe(429);
    expect(result.headers['retry-after']).toBe('900');
    expect(JSON.parse(result.body).retryAfterSeconds).toBe(900);
  });

  it('rejects non-POST methods, malformed bodies, and oversized bodies before forwarding', async () => {
    const fetchImpl = vi.fn();

    const methodResult = await forwardAdminRequest({ method: 'GET', body: null, env, fetchImpl });
    const malformedResult = await forwardAdminRequest({ method: 'POST', body: '{', headers: requestHeaders, env, fetchImpl });
    const oversizedResult = await forwardAdminRequest({
      method: 'POST', body: { value: 'x'.repeat(8192) }, headers: requestHeaders, env, fetchImpl,
    });

    expect(methodResult.status).toBe(405);
    expect(malformedResult.status).toBe(400);
    expect(oversizedResult.status).toBe(413);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails closed instead of trusting a malformed forwarded client address', async () => {
    const fetchImpl = vi.fn();
    const result = await forwardAdminRequest({
      method: 'POST', body: { action: 'check' },
      headers: { 'x-forwarded-for': '198.51.100.4, not-an-ip' }, env, fetchImpl,
    });

    expect(result.status).toBe(503);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails closed when server configuration is missing or malformed', async () => {
    const fetchImpl = vi.fn();
    const missingKey = await forwardAdminRequest({
      method: 'POST', body: { action: 'check' }, env: { VITE_SUPABASE_URL: env.VITE_SUPABASE_URL }, fetchImpl,
    });
    const insecureUrl = await forwardAdminRequest({
      method: 'POST', body: { action: 'check' }, headers: requestHeaders,
      env: { ...env, VITE_SUPABASE_URL: 'http://example.supabase.co' }, fetchImpl,
    });

    expect(missingKey.status).toBe(503);
    expect(insecureUrl.status).toBe(503);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns a generic 502 if the upstream fetch fails', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('transport details must not escape'));

    const result = await forwardAdminRequest({
      method: 'POST', body: { action: 'check' }, headers: requestHeaders, env, fetchImpl,
    });

    expect(result.status).toBe(502);
    expect(JSON.parse(result.body)).toEqual({ error: 'The upstream administrator service could not be reached.' });
    expect(result.body).not.toContain('transport details');
  });
});
