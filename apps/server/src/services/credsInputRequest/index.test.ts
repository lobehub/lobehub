import { beforeEach, describe, expect, it, vi } from 'vitest';

import { canAnswerCredsInputRequest, CredsInputRequestService } from './index';

const { getMember, markSubmitted, read } = vi.hoisted(() => ({
  getMember: vi.fn(),
  markSubmitted: vi.fn(),
  read: vi.fn(),
}));

vi.mock('@/server/services/redis', () => ({
  redisService: { credsInputRequest: { markSubmitted, read } },
}));

vi.mock('@/database/models/workspaceMember', () => ({
  WorkspaceMemberModel: vi.fn().mockImplementation(function () {
    return { getMember };
  }),
}));

const db = {} as any;

const pending = (overrides: Record<string, unknown> = {}) => ({
  agentId: 'agent-1',
  createdAt: Date.now(),
  expiresAt: Date.now() + 60_000,
  fieldNames: ['FEISHU_APP_SECRET'],
  key: 'feishu-app',
  name: 'Feishu App Secret',
  type: 'kv-env',
  userId: 'owner',
  workspaceId: null,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  getMember.mockResolvedValue(undefined);
  markSubmitted.mockResolvedValue(true);
});

describe('canAnswerCredsInputRequest', () => {
  it('lets only the run user answer a personal request', () => {
    const request = { userId: 'owner', workspaceId: null };

    expect(canAnswerCredsInputRequest(request, { isWorkspaceMember: false, userId: 'owner' })).toBe(
      true,
    );
    expect(canAnswerCredsInputRequest(request, { isWorkspaceMember: true, userId: 'other' })).toBe(
      false,
    );
  });

  it('lets a member of the workspace answer a workspace request', () => {
    const request = { userId: 'owner', workspaceId: 'ws-1' };

    expect(canAnswerCredsInputRequest(request, { isWorkspaceMember: true, userId: 'other' })).toBe(
      true,
    );
    expect(canAnswerCredsInputRequest(request, { isWorkspaceMember: false, userId: 'owner' })).toBe(
      false,
    );
  });
});

describe('CredsInputRequestService', () => {
  it('shows the run user a pending personal request without its owner', async () => {
    read.mockResolvedValue(pending());

    const result = await new CredsInputRequestService(db, 'owner').lookup('tok');

    expect(result).toEqual({
      request: {
        description: undefined,
        expiresAt: expect.any(Number),
        fieldNames: ['FEISHU_APP_SECRET'],
        key: 'feishu-app',
        name: 'Feishu App Secret',
        type: 'kv-env',
        workspaceId: null,
      },
      status: 'pending',
    });
    expect(getMember).not.toHaveBeenCalled();
  });

  it('refuses someone else a personal request', async () => {
    read.mockResolvedValue(pending());

    expect(await new CredsInputRequestService(db, 'stranger').lookup('tok')).toEqual({
      status: 'forbidden',
    });
  });

  it('checks workspace membership for a workspace request', async () => {
    read.mockResolvedValue(pending({ workspaceId: 'ws-1' }));
    getMember.mockResolvedValue({ role: 'member' });

    const result = await new CredsInputRequestService(db, 'teammate').lookup('tok');

    expect(getMember).toHaveBeenCalledWith('ws-1', 'teammate');
    expect(result.status).toBe('pending');
  });

  it('refuses a workspace request to a non-member, even the run user who left', async () => {
    read.mockResolvedValue(pending({ workspaceId: 'ws-1' }));

    expect((await new CredsInputRequestService(db, 'owner').lookup('tok')).status).toBe(
      'forbidden',
    );
  });

  it('reads an unknown or expired token as expired', async () => {
    read.mockResolvedValueOnce(null);
    expect((await new CredsInputRequestService(db, 'owner').lookup('tok')).status).toBe('expired');

    read.mockResolvedValueOnce(pending({ expiresAt: Date.now() - 1 }));
    expect((await new CredsInputRequestService(db, 'owner').lookup('tok')).status).toBe('expired');
  });

  it('reports a used link as submitted', async () => {
    read.mockResolvedValue(pending({ submittedAt: Date.now() }));

    expect((await new CredsInputRequestService(db, 'owner').lookup('tok')).status).toBe(
      'submitted',
    );
  });

  it('completes a pending request once', async () => {
    read.mockResolvedValue(pending());

    const result = await new CredsInputRequestService(db, 'owner').complete('tok');

    expect(markSubmitted).toHaveBeenCalledWith('tok');
    expect(result.status).toBe('submitted');
  });

  it('does not let someone else complete a request', async () => {
    read.mockResolvedValue(pending());

    const result = await new CredsInputRequestService(db, 'stranger').complete('tok');

    expect(markSubmitted).not.toHaveBeenCalled();
    expect(result.status).toBe('forbidden');
  });
});
