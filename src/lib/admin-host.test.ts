import { describe, expect, it } from 'vitest';
import { isAdminPath } from './admin-host';

describe('isAdminPath', () => {
  it('allows the dedicated admin path with or without a trailing slash', () => {
    expect(isAdminPath('/admin')).toBe(true);
    expect(isAdminPath('/admin/')).toBe(true);
  });

  it('does not allow an admin login on a public or unrelated path', () => {
    expect(isAdminPath('/')).toBe(false);
    expect(isAdminPath('/signin')).toBe(false);
    expect(isAdminPath('/administrator')).toBe(false);
    expect(isAdminPath('/admin/audit')).toBe(false);
    expect(isAdminPath('/admin.html')).toBe(false);
  });
});
