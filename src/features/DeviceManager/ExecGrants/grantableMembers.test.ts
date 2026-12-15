import { describe, expect, it } from 'vitest';

import type { WorkspaceMemberWithProfile } from '@/business/client/hooks/useWorkspaceMembers';

import { expiresAtFor, grantableMembers } from './grantableMembers';

const member = (userId: string, role: string) => ({ role, userId }) as WorkspaceMemberWithProfile;

describe('grantableMembers', () => {
  const members = [
    member('owner-1', 'owner'),
    member('admin-1', 'admin'),
    member('viewer-1', 'viewer'),
    member('enroller', 'member'),
    member('granted', 'member'),
    member('plain', 'member'),
  ];

  it('offers only plain members who are not the enroller and hold no grant yet', () => {
    const result = grantableMembers(members, {
      enrollerUserId: 'enroller',
      grantedUserIds: new Set(['granted']),
    });
    expect(result.map((m) => m.userId)).toEqual(['plain']);
  });
});

describe('expiresAtFor', () => {
  it('adds the hours to now, and leaves a never-expiring grant without a date', () => {
    expect(expiresAtFor(24, 0)?.getTime()).toBe(24 * 3_600_000);
    expect(expiresAtFor(null)).toBeUndefined();
  });
});
