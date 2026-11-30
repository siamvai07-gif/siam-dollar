import { describe, expect, it } from 'vitest';
import { adminErrorPayload, adminErrorStatus } from './admin-error';

describe('admin function error context', () => {
  it('reads a Response payload without consuming the original body', async () => {
    const response = new Response(JSON.stringify({ error: 'Invalid administrator key.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });

    expect(adminErrorStatus(response)).toBe(401);
    expect(await adminErrorPayload(response)).toEqual({ error: 'Invalid administrator key.' });
    await expect(response.json()).resolves.toEqual({ error: 'Invalid administrator key.' });
  });

  it('handles an already-consumed Response body without throwing', async () => {
    const response = new Response(JSON.stringify({ error: 'Expired session.' }), { status: 401 });
    await response.json();

    expect(adminErrorStatus(response)).toBe(401);
    await expect(adminErrorPayload(response)).resolves.toBeNull();
  });

  it('reads a plain object context without assuming it has clone()', async () => {
    const context = { status: 429, error: 'Too many attempts.', retryAfterSeconds: 90 };

    expect(adminErrorStatus(context)).toBe(429);
    expect(await adminErrorPayload(context)).toEqual({
      error: 'Too many attempts.',
      retryAfterSeconds: 90,
    });
  });

  it('ignores non-function clone properties on ordinary objects', async () => {
    const context = { status: 500, error: 'Service unavailable.', clone: 'not a function' };

    expect(adminErrorStatus(context)).toBe(500);
    expect(await adminErrorPayload(context)).toEqual({ error: 'Service unavailable.' });
  });

  it('returns no payload for malformed or unrelated context values', async () => {
    expect(await adminErrorPayload(null)).toBeNull();
    expect(await adminErrorPayload({ status: 500, details: 'No JSON payload' })).toBeNull();
    expect(adminErrorStatus('not a response')).toBeUndefined();
  });
});
