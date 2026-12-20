import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { shareChatService } from '@/services/shareChat';
import type { ChatStore } from '@/store/chat/store';

import {
  branchPrecondition,
  refreshOperationTicket,
  rememberAdmittedHarness,
  requireOperationGateway,
} from './gatewayStartRequest';

vi.mock('@/services/aiAgent', () => ({ aiAgentService: { refreshGatewayToken: vi.fn() } }));
vi.mock('@/services/shareChat', () => ({ shareChatService: { refreshGatewayToken: vi.fn() } }));
vi.mock('@/helpers/gatewayMode', () => ({
  getGatewayServerConfig: () => ({}),
  operationGatewayUrl: () => undefined,
}));

describe('admitted topic binding', () => {
  it('repairs a stale binding without clearing sibling topic metadata or downgrading on late responses', () => {
    const update = vi.fn();
    const topic = { id: 'a', metadata: { workingDirectory: '/work' } };
    const state = {
      topicDataMap: {},
      topicDetailMap: { a: topic },
      internal_dispatchTopic: update,
    } as unknown as ChatStore;
    const result = { engine: 'go-v1' as const, topicId: 'a' };
    rememberAdmittedHarness(state, { topicId: 'a' }, result);
    expect(update).toHaveBeenCalledWith({
      id: 'a',
      type: 'updateTopic',
      value: { metadata: { harness: 'go-v1', workingDirectory: '/work' } },
    });
    rememberAdmittedHarness(state, { topicId: 'b' }, result);
    rememberAdmittedHarness(state, { topicId: 'a', agentShareId: 'share' }, result);
    rememberAdmittedHarness(state, { topicId: 'a' }, { ...result, engine: 'legacy' });
    Object.assign(topic.metadata, { harness: 'go-v1' });
    rememberAdmittedHarness(state, { topicId: 'a' }, result);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('branch history precondition', () => {
  const context = { topicId: 'topic', threadId: 'thread' };
  const parent = {
    ...context,
    id: 'm1',
    role: 'assistant' as const,
    metadata: { loopHistoryRev: 7 },
  };
  it('uses only the selected visible parent, including revision zero', () => {
    const newer = { ...parent, id: 'm2', metadata: { loopHistoryRev: 8 } };
    expect(branchPrecondition([parent, newer], context, 'm1')).toEqual({ historyRev: 7 });
    expect(
      branchPrecondition([{ ...parent, metadata: { loopHistoryRev: 0 } }], context, 'm1'),
    ).toEqual({ historyRev: 0 });
  });
  it('omits revisions for other topics, new branches, legacy rows or missing parents', () => {
    for (const target of [
      { ...context, isNew: true },
      { ...context, threadId: 'other' },
      { topicId: 'other' },
      {},
    ]) {
      expect(branchPrecondition([parent], target, 'm1')).toEqual({});
    }
    const copy = { ...parent, metadata: { ...parent.metadata, copied: true } };
    expect(branchPrecondition([copy], context, copy.id)).toEqual({});
    expect(branchPrecondition([parent], context, 'other')).toEqual({});
    expect(branchPrecondition([parent], context)).toEqual({});
    expect(branchPrecondition([{ ...parent, role: 'user' }], context, 'm1')).toEqual({});
    for (const value of [undefined, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        branchPrecondition([{ ...parent, metadata: { loopHistoryRev: value } }], context, 'm1'),
      ).toEqual({});
    }
  });
});

describe('Go visitor routing', () => {
  afterEach(() => vi.clearAllMocks());
  const ticket = {
    engine: 'go-v1' as const,
    gatewayUrl: 'https://go.test',
    operationId: 'op1',
    scope: 'visitor',
    token: 'visitor-ticket',
  };
  const refresh = () => refreshOperationTicket('t', 'shared', 'go-v1', 'op1');

  it('does not require a separately exposed owner gateway and never reads an owner token', async () => {
    expect(requireOperationGateway('go-v1', 'shared', ticket)).toBe(ticket.gatewayUrl);
    vi.mocked(shareChatService.refreshGatewayToken).mockResolvedValueOnce(ticket);
    await expect(refresh()).resolves.toEqual({
      observer: true,
      token: ticket.token,
      visitorGateway: ticket.gatewayUrl,
    });
    expect(shareChatService.refreshGatewayToken).toHaveBeenCalledWith('shared', 't');
    expect(aiAgentService.refreshGatewayToken).not.toHaveBeenCalled();
  });

  it.each([
    { scope: 'owner' },
    { gatewayUrl: undefined },
    { operationId: 'op2' },
    { engine: 'legacy' as const },
  ])('fails closed for an unexpected route %o', async (override) => {
    vi.mocked(shareChatService.refreshGatewayToken).mockResolvedValueOnce({
      ...ticket,
      ...override,
    });
    await expect(refresh()).rejects.toThrow();
    expect(aiAgentService.refreshGatewayToken).not.toHaveBeenCalled();
  });
});
