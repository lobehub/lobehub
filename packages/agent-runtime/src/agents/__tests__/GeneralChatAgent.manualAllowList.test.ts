import { type ChatToolPayload } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { type AgentRuntimeContext, type AgentState } from '../../types';
import { GeneralChatAgent } from '../GeneralChatAgent';

/**
 * "Approve, and don't ask again for similar actions" puts a tool on the
 * user's allow-list. Manual mode honours it like allow-list mode does, but a
 * call that must always ask is never skipped.
 */
describe('GeneralChatAgent — remembered tools in manual mode', () => {
  const createState = (overrides?: Partial<AgentState>): AgentState => ({
    cost: {
      calculatedAt: new Date().toISOString(),
      currency: 'USD',
      llm: { byModel: [], currency: 'USD', total: 0 },
      tools: { byTool: [], currency: 'USD', total: 0 },
      total: 0,
    },
    createdAt: new Date().toISOString(),
    lastModified: new Date().toISOString(),
    messages: [],
    operationId: 'test-session',
    status: 'running',
    stepCount: 0,
    toolManifestMap: {},
    usage: {
      humanInteraction: {
        approvalRequests: 0,
        promptRequests: 0,
        selectRequests: 0,
        totalWaitingTimeMs: 0,
      },
      llm: { apiCalls: 0, processingTimeMs: 0, tokens: { input: 0, output: 0, total: 0 } },
      tools: { byTool: [], totalCalls: 0, totalTimeMs: 0 },
    },
    ...overrides,
  });

  const createContext = (toolsCalling: ChatToolPayload[]): AgentRuntimeContext => ({
    payload: { hasToolsCalling: true, parentMessageId: 'msg-1', toolsCalling },
    phase: 'llm_result',
    session: { messageCount: 0, sessionId: 'test-session', status: 'running', stepCount: 0 },
  });

  const createAgent = () =>
    new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      modelRuntimeConfig: { model: 'gpt-4o-mini', provider: 'openai' },
      operationId: 'test-session',
    });

  const bash: ChatToolPayload = {
    apiName: 'bash',
    arguments: '{"command":"ls"}',
    id: 'call-1',
    identifier: 'bash',
    type: 'builtin',
  };

  it.each(['manual', 'allow-list', 'auto-run'] as const)(
    'blocks tools that need approval without parking an unattended %s run',
    async (approvalMode) => {
      const tools = [
        { ...bash, apiName: 'renderUI', id: 'a2ui', identifier: 'lobe-a2ui' },
        {
          ...bash,
          apiName: 'deliverToRoute',
          id: 'delivery',
          identifier: 'builtin-webhook-delivery',
        },
        { ...bash, id: 'remembered', identifier: 'remembered' },
        bash,
        { ...bash, id: 'always', identifier: 'always' },
      ];
      const state = createState({
        toolManifestMap: {
          'always': { humanIntervention: 'always', identifier: 'always' },
          'bash': { humanIntervention: 'required', identifier: 'bash' },
          'lobe-a2ui': { humanIntervention: 'never', identifier: 'lobe-a2ui' },
          'builtin-webhook-delivery': {
            humanIntervention: 'never',
            identifier: 'builtin-webhook-delivery',
          },
          'remembered': { humanIntervention: 'required', identifier: 'remembered' },
        },
        principal: {
          policy: {
            userIntervention: {
              allowList: [
                'remembered/bash',
                'lobe-a2ui/renderUI',
                'builtin-webhook-delivery/deliverToRoute',
              ],
              approvalMode,
              unattended: true,
            },
          },
        },
      });
      const result = await createAgent().runner(createContext(tools), state);
      expect(result).toEqual([
        {
          payload: {
            parentMessageId: 'msg-1',
            toolsCalling: tools.slice(0, approvalMode === 'auto-run' ? 4 : 3),
          },
          type: 'call_tools_batch',
        },
        {
          payload: expect.objectContaining({
            blockedReason: 'human_intervention_unavailable',
            toolsCalling: tools.slice(approvalMode === 'auto-run' ? 4 : 3),
          }),
          type: 'resolve_blocked_tools',
        },
      ]);
    },
  );

  it('blocks an unlisted tool with no manifest approval policy in an unattended allow-list run', async () => {
    const state = createState({
      toolManifestMap: { bash: { identifier: 'bash' } },
      userInterventionConfig: { allowList: [], approvalMode: 'allow-list', unattended: true },
    });

    expect(await createAgent().runner(createContext([bash]), state)).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          blockedReason: 'human_intervention_unavailable',
          toolsCalling: [bash],
        }),
        type: 'resolve_blocked_tools',
      }),
    ]);
  });

  it('runs a remembered tool without asking', async () => {
    const state = createState({
      toolManifestMap: { bash: { humanIntervention: 'required', identifier: 'bash' } },
      userInterventionConfig: { allowList: ['bash/bash'], approvalMode: 'manual' },
    });

    const result = await createAgent().runner(createContext([bash]), state);

    expect(result).toEqual([
      { payload: { parentMessageId: 'msg-1', toolCalling: bash }, type: 'call_tool' },
    ]);
  });

  it('still asks for a tool that is not remembered', async () => {
    const state = createState({
      toolManifestMap: { bash: { humanIntervention: 'required', identifier: 'bash' } },
      userInterventionConfig: { allowList: [], approvalMode: 'manual' },
    });

    const result = await createAgent().runner(createContext([bash]), state);

    expect(result).toEqual([
      {
        parentMessageId: 'msg-1',
        pendingToolsCalling: [bash],
        reason: 'human_intervention_required',
        type: 'request_human_approve',
      },
    ]);
  });

  it('never skips a call that must always ask, even when remembered', async () => {
    const state = createState({
      toolManifestMap: { bash: { humanIntervention: 'always', identifier: 'bash' } },
      userInterventionConfig: { allowList: ['bash/bash'], approvalMode: 'manual' },
    });

    const result = await createAgent().runner(createContext([bash]), state);

    expect(result).toEqual([
      {
        parentMessageId: 'msg-1',
        pendingToolsCalling: [bash],
        reason: 'human_intervention_required',
        type: 'request_human_approve',
      },
    ]);
  });

  it('honors an approval remembered before the tool was renamed', async () => {
    const createWebhook = { ...bash, apiName: 'createWebhook', identifier: 'builtin-webhook' };
    const state = createState({
      toolManifestMap: {
        'builtin-webhook': { humanIntervention: 'required', identifier: 'builtin-webhook' },
      },
      userInterventionConfig: {
        allowList: ['lobe-webhook/createWebhook'],
        approvalMode: 'manual',
      },
    });

    expect(await createAgent().runner(createContext([createWebhook]), state)).toEqual([
      { payload: { parentMessageId: 'msg-1', toolCalling: createWebhook }, type: 'call_tool' },
    ]);
  });
});
