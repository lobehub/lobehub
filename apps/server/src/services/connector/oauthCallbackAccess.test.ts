import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DecryptedConnector } from '@/database/models/connector';
import type { LobeChatDatabase } from '@/database/type';

import { canFinishConnectorOAuth } from './oauthCallbackAccess';

const { mockGetMember, mockMemberManage } = vi.hoisted(() => ({
  mockGetMember: vi.fn(),
  mockMemberManage: vi.fn(),
}));

vi.mock('@/database/models/workspaceMember', () => ({
  WorkspaceMemberModel: vi.fn(function () {
    return { getMember: mockGetMember };
  }),
}));
vi.mock('@/database/models/workspace', () => ({
  WorkspaceModel: vi.fn(function () {
    return { getConnectorMemberManage: mockMemberManage };
  }),
}));

const db = {} as LobeChatDatabase;
const shared = {
  id: 'c1',
  userId: 'creator',
  visibility: 'workspace',
} as unknown as DecryptedConnector;
const check = (connector: DecryptedConnector, workspaceId: string | null = 'ws1') =>
  canFinishConnectorOAuth(db, { connector, userId: 'u1', workspaceId });

beforeEach(() => {
  vi.clearAllMocks();
  mockGetMember.mockResolvedValue({ role: 'member' });
  mockMemberManage.mockResolvedValue('all_members');
});

describe('canFinishConnectorOAuth', () => {
  it('lets a personal flow finish without a workspace lookup', async () => {
    await expect(check(shared, null)).resolves.toBe(true);
    expect(mockGetMember).not.toHaveBeenCalled();
  });

  it.each([
    ['no longer a member', null, 'all_members', false],
    ['now a viewer', { role: 'viewer' }, 'all_members', false],
    ['a member after connectors became admins-only', { role: 'member' }, 'admins_only', false],
    ['a member while all members manage connectors', { role: 'member' }, 'all_members', true],
    ['an admin while connectors are admins-only', { role: 'admin' }, 'admins_only', true],
  ])('applies the current policy to a user who is %s', async (_name, member, manage, allowed) => {
    mockGetMember.mockResolvedValue(member);
    mockMemberManage.mockResolvedValue(manage);

    await expect(check(shared)).resolves.toBe(allowed);
    expect(mockGetMember).toHaveBeenCalledWith('ws1', 'u1');
  });

  it("keeps another member's private connector to its creator", async () => {
    const privateRow = { ...shared, visibility: 'private' } as DecryptedConnector;

    await expect(check(privateRow)).resolves.toBe(false);
    await expect(check({ ...privateRow, userId: 'u1' } as DecryptedConnector)).resolves.toBe(true);
  });

  it('surfaces a failed membership lookup', async () => {
    mockGetMember.mockRejectedValue(new Error('db down'));

    await expect(check(shared)).rejects.toThrow('db down');
  });
});
