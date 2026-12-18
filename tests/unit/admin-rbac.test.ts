import { describe, it, expect } from 'vitest';
import { isAdminPanelAllowed } from '@/lib/auth/require-admin';

describe('isAdminPanelAllowed', () => {
  it('allows admin regardless of signupSource', () => {
    expect(isAdminPanelAllowed({ role: 'admin', signupSource: 'invited' })).toBe(true);
    expect(isAdminPanelAllowed({ role: 'admin', signupSource: 'self' })).toBe(true);
  });

  it('allows invited operator', () => {
    expect(isAdminPanelAllowed({ role: 'operator', signupSource: 'invited' })).toBe(true);
  });

  it('denies self-registered operator', () => {
    expect(isAdminPanelAllowed({ role: 'operator', signupSource: 'self' })).toBe(false);
  });
});
