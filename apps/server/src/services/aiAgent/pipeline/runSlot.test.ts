// @vitest-environment node
import { ChatErrorType } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentConfigWithId } from '@/server/services/agent';

import type { InternalExecAgentParams } from '../types';
import {
  bindRunSlot,
  claimRunSlot,
  releaseUnstartedRunSlot,
  resolveRunSlotPolicy,
  type RunSlotClaim,
} from './runSlot';

const slots = vi.hoisted(() => ({
  acquireAgentRunSlot: vi.fn(),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
}));

vi.mock('@/server/services/agentRuntime/runSlots', () => slots);

const agentConfig = { id: 'agt_1', model: 'gpt-4o' } as AgentConfigWithId;
const composerSend = {
  agentId: 'agt_1',
  interactiveStart: true,
  prompt: 'hi',
} as InternalExecAgentParams;

const policyOf = (params: Partial<InternalExecAgentParams>, workspaceId?: string) =>
  resolveRunSlotPolicy({ ...composerSend, ...params } as InternalExecAgentParams, {
    agentConfig,
    workspaceId,
  });

describe('resolveRunSlotPolicy', () => {
  it('refuses a fresh composer send past the cap', () => {
    expect(policyOf({})).toBe('enforced');
  });

  it('counts but never refuses a run that continues one already started', () => {
    expect(policyOf({ resumeApproval: { decision: 'approved' } as any })).toBe('counted');
    expect(policyOf({ steer: true } as any)).toBe('counted');
    expect(policyOf({ parentMessageId: 'msg_1' })).toBe('counted');
    expect(policyOf({ interactiveStart: false })).toBe('counted');
  });

  it('exempts sub-agent, group member and background runs', () => {
    expect(policyOf({ parentOperationId: 'op_parent' })).toBe('exempt');
    expect(policyOf({ appContext: { isSubAgent: true } as any })).toBe('exempt');
    expect(policyOf({ appContext: { orchestrationRole: 'member' } as any })).toBe('exempt');
    expect(policyOf({ trigger: 'cron' } as any)).toBe('exempt');
    expect(policyOf({ trigger: 'cron' } as any, 'ws_1')).toBe('exempt');
    expect(policyOf({ appContext: { isSubAgent: true } as any }, 'ws_1')).toBe('exempt');
  });

  it('caps a Workspace run like a personal one', () => {
    expect(policyOf({}, 'ws_1')).toBe('enforced');
    expect(policyOf({ resumeApproval: { decision: 'approved' } as any }, 'ws_1')).toBe('counted');
    expect(policyOf({ interactiveStart: false, trigger: 'channel' }, 'ws_1')).toBe('counted');
  });

  it('counts external agents in a Workspace but not in the personal space', () => {
    const external = {
      ...agentConfig,
      agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
    } as AgentConfigWithId;

    expect(resolveRunSlotPolicy(composerSend, { agentConfig: external })).toBe('exempt');
    expect(resolveRunSlotPolicy(composerSend, { agentConfig: external, workspaceId: 'ws_1' })).toBe(
      'enforced',
    );
  });
});

const owner = { userId: 'u1', workspaceId: 'ws_1' };

describe('run slot claim', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects the send past the cap with TOO_MANY_REQUESTS and the cap', async () => {
    slots.acquireAgentRunSlot.mockResolvedValue({ acquired: false });
    const claim: RunSlotClaim = {};

    const error = await claimRunSlot(claim, { owner, policy: 'enforced' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TRPCError);
    expect((error as TRPCError).code).toBe('TOO_MANY_REQUESTS');
    expect((error as TRPCError).message).toBe(ChatErrorType.AgentConcurrencyLimitExceeded);
    expect(claim.holderId).toBeUndefined();
  });

  it('takes no slot for an exempt run', async () => {
    const claim: RunSlotClaim = {};
    await claimRunSlot(claim, { owner, policy: 'exempt' });

    expect(slots.acquireAgentRunSlot).not.toHaveBeenCalled();
    await releaseUnstartedRunSlot(claim);
    expect(slots.releaseAgentRunSlot).not.toHaveBeenCalled();
  });

  it('asks a continuation to be counted without enforcement', async () => {
    slots.acquireAgentRunSlot.mockResolvedValue({ acquired: true });
    await claimRunSlot({}, { owner, policy: 'counted' });

    expect(slots.acquireAgentRunSlot).toHaveBeenCalledWith(
      expect.objectContaining({ enforce: false, owner }),
    );
  });

  it('keeps the slot its dispatcher already took instead of taking another', async () => {
    slots.acquireAgentRunSlot.mockResolvedValue({ acquired: true });
    const claim: RunSlotClaim = {};
    await claimRunSlot(claim, { heldBy: 'channel:job_1', owner, policy: 'counted' });

    expect(slots.acquireAgentRunSlot).toHaveBeenCalledWith(
      expect.objectContaining({ holderId: 'channel:job_1' }),
    );
    await bindRunSlot(claim, 'op_1');
    expect(slots.rebindAgentRunSlot).toHaveBeenCalledWith(owner, 'channel:job_1', 'op_1');
  });

  it('moves the slot to the operation and frees it when the operation never starts', async () => {
    slots.acquireAgentRunSlot.mockResolvedValue({ acquired: true });
    const claim: RunSlotClaim = {};
    await claimRunSlot(claim, { owner, policy: 'enforced' });
    const provisional = claim.holderId!;

    await bindRunSlot(claim, 'op_1');
    expect(slots.rebindAgentRunSlot).toHaveBeenCalledWith(owner, provisional, 'op_1');

    await releaseUnstartedRunSlot(claim);
    expect(slots.releaseAgentRunSlot).toHaveBeenCalledWith(owner, 'op_1');
  });

  it('leaves the slot to the started operation once handed off', async () => {
    slots.acquireAgentRunSlot.mockResolvedValue({ acquired: true });
    const claim: RunSlotClaim = {};
    await claimRunSlot(claim, { owner, policy: 'enforced' });
    claim.handedOff = true;

    await releaseUnstartedRunSlot(claim);
    expect(slots.releaseAgentRunSlot).not.toHaveBeenCalled();
  });

  it('returns queue instead of throwing when full, allowQueue is set, and plan is queueable', async () => {
    slots.acquireAgentRunSlot.mockResolvedValue({ acquired: false, queueable: true });
    const claim: RunSlotClaim = {};

    await expect(
      claimRunSlot(claim, { allowQueue: true, owner, policy: 'enforced' }),
    ).resolves.toBe('queue');
    expect(claim.holderId).toBeUndefined();
  });

  it('still throws TOO_MANY_REQUESTS when full and plan is not queueable', async () => {
    slots.acquireAgentRunSlot.mockResolvedValue({ acquired: false, queueable: false });
    const claim: RunSlotClaim = {};

    await expect(
      claimRunSlot(claim, { allowQueue: true, owner, policy: 'enforced' }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });
});
