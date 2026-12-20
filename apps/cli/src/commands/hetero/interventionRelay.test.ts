import { AskUserBridge } from '@lobechat/heterogeneous-agents/askUser';
import { CallerToolBridge } from '@lobechat/heterogeneous-agents/builtinMcp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { startInterventionRelay } from './interventionRelay';

const relay = vi.hoisted(() => ({
  callerToolBridge: undefined as CallerToolBridge | undefined,
  query: vi.fn(),
  server: { stop: vi.fn(async () => {}), unregisterOperation: vi.fn() },
}));

vi.mock('../../api/client', () => ({
  getTrpcClient: async () => ({ aiAgent: { waitInterventionResponse: { query: relay.query } } }),
}));
vi.mock('./builtinMcp', () => ({
  startLobeCcMcpServer: async (
    operationId: string,
    provider: 'claude-code',
    options: { emit: (event: unknown) => void },
  ) => {
    relay.callerToolBridge = new CallerToolBridge(operationId, { emit: options.emit as never });
    return {
      bridge: new AskUserBridge(operationId, { identifier: provider, provider }),
      callerToolBridge: relay.callerToolBridge,
      configPath: '/tmp/lobe-cc-relay-test.json',
      server: relay.server,
    };
  },
}));

const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(disposers.splice(0).map((dispose) => dispose()));
  vi.clearAllMocks();
});

const idle = () =>
  new Promise((resolve) => setTimeout(() => resolve({ events: [], lastEventId: '1-0' }), 20));

describe('startInterventionRelay', () => {
  it('reports a caller tool call through ingest and hands the polled result back to it', async () => {
    const ingester = { push: vi.fn() };
    relay.query
      .mockResolvedValueOnce({
        events: [
          { data: { output: 'board-7', toolCallId: 'call-1' }, type: 'caller_tool_response' },
        ],
        lastEventId: '1-0',
      })
      .mockImplementation(idle);

    const { dispose } = await startInterventionRelay({
      agentType: 'claude-code',
      operationId: 'op-1',
      resolved: { builtinTools: 'none', callerTools: [{ name: 'cad_create_board' }] },
      serverIngester: ingester as never,
    });
    disposers.push(dispose);

    const result = relay.callerToolBridge!.pending({
      arguments: { label: 'base' },
      name: 'cad_create_board',
      toolCallId: 'call-1',
    });

    await expect(result).resolves.toEqual({ images: [], output: 'board-7' });
    expect(ingester.push).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: 'cad_create_board', toolCallId: 'call-1' }),
        type: 'caller_tool_request',
      }),
    );
    expect(relay.query).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'op-1',
        types: ['agent_intervention_response', 'caller_tool_response'],
      }),
    );
  });

  it('creates a claude-code-identified AskUserBridge for grok-build questions', async () => {
    const ingester = { push: vi.fn() };
    relay.query.mockImplementation(idle);

    const { askBridge, dispose } = await startInterventionRelay({
      agentType: 'grok-build',
      operationId: 'op-grok',
      resolved: { builtinTools: 'default', callerTools: [] },
      serverIngester: ingester as never,
    });
    disposers.push(dispose);

    expect(askBridge).toBeInstanceOf(AskUserBridge);

    const pending = askBridge!.pending({
      arguments: { questions: [] },
      interactionKind: 'question',
      toolCallId: 'grok-q-1',
    });
    await vi.waitFor(() => {
      expect(ingester.push).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            identifier: 'claude-code',
            interactionKind: 'question',
            provider: 'grok-build',
            toolCallId: 'grok-q-1',
          }),
          type: 'agent_intervention_request',
        }),
      );
    });
    askBridge!.resolve('grok-q-1', { result: { question: 'answer' } });
    await expect(pending).resolves.toEqual({ result: { question: 'answer' } });
  });

  it('refuses caller tools on a runtime it cannot hold to them', async () => {
    await expect(
      startInterventionRelay({
        agentType: 'qoder',
        operationId: 'op-1',
        resolved: { callerTools: [{ name: 'cad_create_board' }] },
        serverIngester: { push: vi.fn() } as never,
      }),
    ).rejects.toThrow('not supported on qoder');
  });
});
