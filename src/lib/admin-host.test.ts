import { describe, expect, it } from 'vitest';
import { isAdminHostLocation } from './admin-host';

describe('isAdminHostLocation', () => {
  it('opens the admin route directly on the production wallet domain', () => {
    expect(isAdminHostLocation('siam-dollar.vercel.app', '/admin', false)).toBe(true);
    expect(isAdminHostLocation('SIAM-DOLLAR.VERCEL.APP.', '/admin/audit', false)).toBe(true);
  });

  it('also recognizes the existing dedicated admin hostname', () => {
    expect(isAdminHostLocation('admin.siam-dollar.vercel.app', '/', false)).toBe(true);
  });

  it('does not treat the customer home page or unrelated production host as admin', () => {
    expect(isAdminHostLocation('siam-dollar.vercel.app', '/', false)).toBe(false);
    expect(isAdminHostLocation('example.com', '/admin', false)).toBe(false);
  });

  it('allows the explicit admin route during local development', () => {
    expect(isAdminHostLocation('localhost', '/admin', true)).toBe(true);
    expect(isAdminHostLocation('localhost', '/admin/audit', true)).toBe(true);
    expect(isAdminHostLocation('localhost', '/administrator', true)).toBe(false);
    expect(isAdminHostLocation('localhost', '/admin', false)).toBe(false);
  });
});
