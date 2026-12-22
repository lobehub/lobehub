import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { shareChatService } from '@/services/shareChat';
import type { ChatStore } from '@/store/chat/store';
import { LOCAL_MESSAGE_SCOPE } from '@/store/chat/utils/localMessages';
import { branchPrecondition } from '@/store/chat/utils/loopBranch';

import {
  interruptGatewayTaskOrThrow,
  refreshOperationTicket,
  rememberAdmittedHarness,
  requireOperationGateway,
} from './gatewayStartRequest';

vi.mock('@/services/aiAgent', () => ({
  aiAgentService: { refreshGatewayToken: vi.fn(), interruptTask: vi.fn() },
}));
vi.mock('@/services/shareChat', () => ({ shareChatService: { refreshGatewayToken: vi.fn() } }));
vi.mock('@/helpers/gatewayMode', () => ({
  getGatewayServerConfig: () => ({}),
  operationGatewayUrl: () => undefined,
}));

const loop = vi.hoisted(() => ({ view: vi.fn(), command: vi.fn() }));
vi.mock('@/services/agentLoop', () => ({ createLoopClient: () => loop }));
describe('resuming a Go turn', () => {
  const run = { engine: 'go-v1' as const, generation: 1, turnId: 'turn' };
  afterEach(() => {
    vi.clearAllMocks();
  });
  it('stops the current generation after a parked turn has resumed', async () => {
    loop.view.mockResolvedValue({
      turnId: 'turn',
      operationId: 'op',
      generation: 3,
      scope: 'owner',
    });
    await interruptGatewayTaskOrThrow({ operationId: 'op' }, run);
    expect(loop.view).toHaveBeenCalledWith('op');
    expect(loop.command).toHaveBeenCalledWith(
      'turn',
      expect.objectContaining({ generation: 3, kind: 'stop' }),
    );
  });
  it('never redirects a Go cancellation with an incomplete binding to the legacy service', async () => {
    await expect(
      interruptGatewayTaskOrThrow({ operationId: 'op' }, { engine: 'go-v1' }),
    ).rejects.toThrow();
    expect(aiAgentService.interruptTask).not.toHaveBeenCalled();
    expect(loop.command).not.toHaveBeenCalled();
  });

  it.each([{ turnId: 'other' }, { operationId: 'other' }, { scope: 'workspace' }])(
    'does not stop a changed binding %s',
    async (changed) => {
      loop.view.mockResolvedValue({
        turnId: 'turn',
        operationId: 'op',
        generation: 3,
        scope: 'owner',
        ...changed,
      });
      await expect(interruptGatewayTaskOrThrow({ operationId: 'op' }, run)).rejects.toThrow();
      expect(loop.command).not.toHaveBeenCalled();
    },
  );
});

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
  it('accounts for a newer sibling only when this snapshot proves the selected path', () => {
    const user = { ...context, id: 'u', role: 'user' as const, metadata: { activeBranchIndex: 0 } };
    const selected = { ...parent, parentId: user.id };
    const sibling = { ...parent, id: 'm2', parentId: user.id, metadata: { loopHistoryRev: 8 } };
    const later = { ...parent, id: 'm3', parentId: 'm2', metadata: { loopHistoryRev: 10 } };
    const snapshot = [user, selected, sibling, later];
    expect(branchPrecondition(snapshot, context, selected.id)).toEqual({ historyRev: 10 });
    for (const rows of [
      [selected, sibling],
      [user, selected, { ...sibling, id: 'tmp_optimistic' }],
      [
        user,
        selected,
        { ...sibling, metadata: { ...sibling.metadata, scope: LOCAL_MESSAGE_SCOPE } },
      ],
      [{ ...user, parentId: selected.id }, selected, sibling],
      [{ ...user, metadata: { activeBranchIndex: 1 } }, selected, sibling],
      [user, selected, { ...sibling, threadId: 'other' }],
      [user, selected, { ...sibling, metadata: { ...sibling.metadata, copied: true } }],
      [user, selected, { ...sibling, parentId: selected.id }],
      [
        ...snapshot,
        { ...later, id: 'unseen', parentId: selected.id, metadata: { loopHistoryRev: 9 } },
      ],
    ])
      expect(branchPrecondition(rows, context, selected.id)).toEqual({ historyRev: 7 });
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

it('asks for the original thread and operation when refreshing a Go ticket', async () => {
  vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValueOnce({
    engine: 'go-v1',
    operationId: 'op',
    token: 'ticket',
  });
  await refreshOperationTicket('topic', undefined, 'go-v1', 'op', 'thread');
  expect(aiAgentService.refreshGatewayToken).toHaveBeenCalledWith('topic', {
    threadId: 'thread',
    operationId: 'op',
  });
});
