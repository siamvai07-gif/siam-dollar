import { describe, expect, it } from 'vitest';
import { isAdminHostLocation } from './admin-host';

describe('isAdminHostLocation', () => {
  it('recognizes the requested production admin host case-insensitively', () => {
    expect(isAdminHostLocation('admin.siam-dollar.vercel.app', '/', false)).toBe(true);
    expect(isAdminHostLocation('ADMIN.SIAM-DOLLAR.VERCEL.APP.', '/login', false)).toBe(true);
  });

  it('does not turn the customer production host into an admin host by path', () => {
    expect(isAdminHostLocation('siam-dollar.vercel.app', '/admin', false)).toBe(false);
    expect(isAdminHostLocation('siam-dollar.vercel.app', '/', false)).toBe(false);
  });

  it('allows the explicit admin route only during local development', () => {
    expect(isAdminHostLocation('localhost', '/admin', true)).toBe(true);
    expect(isAdminHostLocation('localhost', '/admin/audit', true)).toBe(true);
    expect(isAdminHostLocation('localhost', '/administrator', true)).toBe(false);
    expect(isAdminHostLocation('localhost', '/admin', false)).toBe(false);
  });
});
