// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GroupMemberAnchorNotFoundError } from '@/server/services/agentRuntime/AgentRuntimeService/groupMember';

import { groupMemberCallback } from '../groupMemberCallback';

const mockCompleteGroupActionMember = vi.fn();
const mockGetOperationMetadata = vi.fn();

vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn().mockImplementation(function () {
    return { completeGroupActionMember: mockCompleteGroupActionMember };
  }),
}));

vi.mock('@/server/modules/AgentRuntime', () => ({
  AgentRuntimeCoordinator: vi.fn().mockImplementation(function () {
    return { getOperationMetadata: mockGetOperationMetadata };
  }),
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn().mockResolvedValue({}),
}));

function buildContext(body: unknown) {
  const captures: Array<{ body: any; status: number }> = [];
  const ctx = {
    json: (b: any, status = 200) => {
      captures.push({ body: b, status });
      return Response.json(b, { status });
    },
    req: { json: async () => body },
  } as any;
  return { ctx, getCaptures: () => captures };
}

const validBody = {
  anchorMessageId: 'msg-anchor-1',
  expectedMembers: 1,
  groupToolMessageId: 'msg-group-tool-1',
  mode: 'in_group',
  onComplete: 'resume',
  operationId: 'op-member-1',
  parentOperationId: 'op-supervisor-1',
  reason: 'done',
};

describe('groupMemberCallback handler', () => {
  beforeEach(() => {
    mockCompleteGroupActionMember.mockReset();
    mockGetOperationMetadata.mockReset();
    mockGetOperationMetadata.mockResolvedValue({ userId: 'user-1', workspaceId: 'ws-1' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('acks with 200 when the supervisor anchor is gone, so QStash stops redelivering', async () => {
    mockCompleteGroupActionMember.mockRejectedValue(
      new GroupMemberAnchorNotFoundError('msg-anchor-1', 'op-supervisor-1'),
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ctx, getCaptures } = buildContext(validBody);

    const res = await groupMemberCallback(ctx);

    expect(res.status).toBe(200);
    expect(getCaptures()[0].body).toEqual({
      operationId: 'op-member-1',
      parentOperationId: 'op-supervisor-1',
      resumed: false,
      skipped: 'anchor_not_found',
      success: true,
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('still returns 500 for other failures so transient errors are retried', async () => {
    mockCompleteGroupActionMember.mockRejectedValue(new Error('db connection reset'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ctx, getCaptures } = buildContext(validBody);

    const res = await groupMemberCallback(ctx);

    expect(res.status).toBe(500);
    expect(getCaptures()[0].body.error).toBe('db connection reset');
  });

  it('returns 200 with the resume result on success', async () => {
    mockCompleteGroupActionMember.mockResolvedValue(true);
    const { ctx, getCaptures } = buildContext(validBody);

    const res = await groupMemberCallback(ctx);

    expect(res.status).toBe(200);
    expect(getCaptures()[0].body).toEqual({
      operationId: 'op-member-1',
      parentOperationId: 'op-supervisor-1',
      resumed: true,
      success: true,
    });
  });
});
