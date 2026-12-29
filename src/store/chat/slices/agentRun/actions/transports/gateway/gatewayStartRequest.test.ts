import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { shareChatService } from '@/services/shareChat';
import type { ChatStore } from '@/store/chat/store';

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

const client = vi.hoisted(() => ({ command: vi.fn() }));
vi.mock('@/services/goAgentRuntime', () => ({ createTurnClient: () => client }));
describe('resuming a Go turn', () => {
  const run = { engine: 'go-v1' as const, generation: 1, turnId: 'turn' };
  afterEach(() => {
    vi.clearAllMocks();
  });
  it('stops exactly the turn the user saw', async () => {
    await interruptGatewayTaskOrThrow({ operationId: 'turn' }, run);
    expect(client.command).toHaveBeenCalledExactlyOnceWith('turn', {
      commandId: expect.any(String),
      kind: 'stop',
    });
    expect(aiAgentService.interruptTask).not.toHaveBeenCalled();
  });
  it('never redirects a Go cancellation with an incomplete binding to the legacy service', async () => {
    await expect(
      interruptGatewayTaskOrThrow({ operationId: 'op' }, { engine: 'go-v1' }),
    ).rejects.toThrow();
    expect(aiAgentService.interruptTask).not.toHaveBeenCalled();
    expect(client.command).not.toHaveBeenCalled();
  });

  it('does not stop another turn', async () => {
    await expect(interruptGatewayTaskOrThrow({ operationId: 'other' }, run)).rejects.toThrow();
    expect(client.command).not.toHaveBeenCalled();
  });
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
