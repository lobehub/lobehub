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
  getGatewayServerConfig: () => ({ goAgentGatewayUrl: 'https://go.example' }),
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
  it('repairs a stale binding without clearing sibling topic metadata, and reads it again', () => {
    const update = vi.fn();
    const read = vi.fn(async () => {});
    const topic = { id: 'a', metadata: { workingDirectory: '/work' } };
    const state = {
      topicDataMap: {},
      topicDetailMap: { a: topic },
      internal_dispatchTopic: update,
      refreshTopicDetail: read,
    } as unknown as ChatStore;
    const result = { engine: 'go-v1' as const, topicId: 'a' };
    rememberAdmittedHarness(state, { agentId: 'agent', topicId: 'a' }, result);
    expect(update).toHaveBeenCalledWith({
      id: 'a',
      type: 'updateTopic',
      value: { metadata: { harness: 'go-v1', workingDirectory: '/work' } },
    });
    rememberAdmittedHarness(state, { agentId: 'agent', topicId: 'b' }, result);
    rememberAdmittedHarness(
      state,
      { agentId: 'agent', topicId: 'a', agentShareId: 'share' },
      result,
    );
    rememberAdmittedHarness(
      state,
      { agentId: 'agent', topicId: 'a' },
      { ...result, engine: 'legacy' },
    );
    Object.assign(topic.metadata, { harness: 'go-v1' });
    rememberAdmittedHarness(state, { agentId: 'agent', topicId: 'a' }, result);
    expect(update).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    // Somebody switched it back meanwhile.
    rememberAdmittedHarness(
      state,
      { agentId: 'agent', topicId: 'a' },
      { ...result, engine: 'legacy' },
    );
    expect(read).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('knows that the rollout brought the topic, which is no choice to show', () => {
    const update = vi.fn();
    const state = {
      topicDataMap: {},
      topicDetailMap: { a: { id: 'a' } },
      internal_dispatchTopic: update,
      refreshTopicDetail: vi.fn(async () => {}),
    } as unknown as ChatStore;
    const harnessUpgrade = {
      at: '2026-12-30T00:00:00.000Z',
      by: 'existing-topics',
      source: 'rollout' as const,
      to: 'go-v1' as const,
    };
    rememberAdmittedHarness(
      state,
      { agentId: 'agent', topicId: 'a' },
      { engine: 'go-v1', harnessUpgrade, topicId: 'a' },
    );
    expect(update).toHaveBeenCalledWith({
      id: 'a',
      type: 'updateTopic',
      value: { metadata: { harness: 'go-v1', harnessUpgrade } },
    });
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

it('takes a silent model from the ticket only if it is of the run that is asked about', async () => {
  const wait = { at: 2, elapsedMs: 1, since: 1, state: 'first_chunk' as const };
  const read = async (llmCallId: string) => {
    vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValueOnce({
      modelWait: { ...wait, llmCallId },
      token: 'ticket',
    });
    return (await refreshOperationTicket('topic', undefined, 'legacy', 'op_1')).modelWait;
  };
  await expect(read('op_1:0:g:1')).resolves.toMatchObject(wait);
  await expect(read('op_10:0:g:1')).resolves.toBeUndefined();
  // Nothing keeps it waiting, which is more than not to know.
  vi.mocked(aiAgentService.refreshGatewayToken).mockResolvedValueOnce({
    modelWait: null,
    token: 'ticket',
  });
  await expect(refreshOperationTicket('topic', undefined, 'legacy', 'op_1')).resolves.toMatchObject(
    { modelWait: null },
  );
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
