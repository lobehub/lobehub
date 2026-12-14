import { type ChatToolPayload, type GlobalInterventionAuditConfig } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { type AgentRuntimeContext, type AgentState } from '../../types';
import { GeneralChatAgent } from '../GeneralChatAgent';

/**
 * A `required` global audit (the security blacklist's overridable tier) is a
 * rule a person may wave through. Auto-run is the user's own standing
 * approval; a headless run has nobody to ask, so the call is returned as a
 * blocked result instead of running.
 */
describe('GeneralChatAgent — required global audits in headless runs', () => {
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

  const createAgent = (globalInterventionAudits?: GlobalInterventionAuditConfig[]) =>
    new GeneralChatAgent({
      agentConfig: { maxSteps: 100 },
      globalInterventionAudits,
      modelRuntimeConfig: { model: 'gpt-4o-mini', provider: 'openai' },
      operationId: 'test-session',
    });

  const softBlocker: GlobalInterventionAuditConfig = {
    policy: 'required',
    resolver: async () => true,
    type: 'softBlocker',
  };

  const customCall: ChatToolPayload = {
    apiName: 'doSomething',
    arguments: '{}',
    id: 'call-1',
    identifier: 'my-tool',
    type: 'default',
  };

  const blocked = (toolsCalling: ChatToolPayload[]) => [
    {
      payload: {
        blockedContent:
          'This run cannot wait for user interaction. Continue in a user-facing conversation to answer questions or approve tools.',
        blockedReason: 'human_intervention_unavailable',
        parentMessageId: 'msg-1',
        toolsCalling,
      },
      type: 'resolve_blocked_tools',
    },
  ];

  it('returns a blocked result for a required audit match in headless mode', async () => {
    const state = createState({
      toolManifestMap: { 'my-tool': { humanIntervention: 'never', identifier: 'my-tool' } },
      userInterventionConfig: { approvalMode: 'headless' },
    });

    const result = await createAgent([softBlocker]).runner(createContext([customCall]), state);

    expect(result).toEqual(blocked([customCall]));
  });

  it('still runs a required audit match in auto-run mode', async () => {
    const state = createState({
      toolManifestMap: { 'my-tool': { identifier: 'my-tool' } },
      userInterventionConfig: { approvalMode: 'auto-run' },
    });

    const result = await createAgent([softBlocker]).runner(createContext([customCall]), state);

    expect(result).toEqual([
      { payload: { parentMessageId: 'msg-1', toolCalling: customCall }, type: 'call_tool' },
    ]);
  });

  it('still runs a tool whose own policy is required in headless mode', async () => {
    const state = createState({
      toolManifestMap: { 'my-tool': { humanIntervention: 'required', identifier: 'my-tool' } },
      userInterventionConfig: { approvalMode: 'headless' },
    });

    const result = await createAgent().runner(createContext([customCall]), state);

    expect(result).toEqual([
      { payload: { parentMessageId: 'msg-1', toolCalling: customCall }, type: 'call_tool' },
    ]);
  });

  it.each([
    { args: { command: 'cat ~/.ssh/id_ed25519' }, label: 'command' },
    { args: { path: '/home/user/.ssh/id_rsa' }, label: 'path' },
    { args: { command: 'cat .env' }, label: 'env file' },
  ])(
    'returns a blocked result for a default required-tier blacklist match ($label)',
    async ({ args }) => {
      const call: ChatToolPayload = {
        apiName: 'runCommand',
        arguments: JSON.stringify(args),
        id: 'call-1',
        identifier: 'local-system',
        type: 'builtin',
      };
      const state = createState({
        toolManifestMap: {
          'local-system': { humanIntervention: 'never', identifier: 'local-system' },
        },
        userInterventionConfig: { approvalMode: 'headless' },
      });

      const result = await createAgent().runner(createContext([call]), state);

      expect(result).toEqual(blocked([call]));
    },
  );
});
