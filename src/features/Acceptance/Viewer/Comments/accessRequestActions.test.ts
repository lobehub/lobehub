import { describe, expect, it } from 'vitest';

import { accessRequestActions } from './accessRequestActions';

describe('accessRequestActions', () => {
  it("offers a decider both answers on someone else's pending request", () => {
    expect(accessRequestActions({ canManage: true, own: false, status: 'pending' })).toEqual([
      'decline',
      'grant',
    ]);
  });

  it('only lets a decider drop their own pending request, never grant it', () => {
    expect(accessRequestActions({ canManage: true, own: true, status: 'pending' })).toEqual([
      'decline',
    ]);
  });

  it('lets a decider take back a grant, their own included', () => {
    expect(accessRequestActions({ canManage: true, own: true, status: 'granted' })).toEqual([
      'revoke',
    ]);
    expect(accessRequestActions({ canManage: true, own: false, status: 'granted' })).toEqual([
      'revoke',
    ]);
  });

  it('offers nothing to someone who does not decide, or on a closed request', () => {
    expect(accessRequestActions({ canManage: false, own: false, status: 'pending' })).toEqual([]);
    expect(accessRequestActions({ canManage: true, own: false, status: 'revoked' })).toEqual([]);
  });
});
