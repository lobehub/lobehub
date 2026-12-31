import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { createRunFacts } from '../../runFacts';
import { prepareOperation } from '../operationPrep';

const { getPersonaDocument } = vi.hoisted(() => ({ getPersonaDocument: vi.fn() }));

vi.mock('@/server/services/agentEvalMemory', () => ({
  AgentEvalMemoryService: vi.fn(function () {
    return { getPersonaDocument };
  }),
}));

const deps = () =>
  ({
    agentDocumentsService: { findRowByDocumentId: vi.fn(async () => undefined) },
    agentModel: {},
    bindTopicWorkingDirectory: vi.fn(async () => {}),
    db: {},
    messageModel: { update: vi.fn(async () => {}) },
    topicModel: {},
    userId: 'user-1',
  }) as never;

const ctx = () =>
  ({
    agentConfig: { agencyConfig: undefined, chatConfig: {}, plugins: [] },
    appContext: {},
    assistantMessageId: 'msg-assistant',
    model: 'gpt-4',
    parentMessageId: undefined,
    prompt: 'hello',
    provider: 'openai',
    resolvedAgentId: 'agt-1',
    runFacts: createRunFacts({ db: {} as never, userId: 'user-1' }),
    shareGate: undefined,
    topicId: 'tpc-1',
    trigger: RequestTrigger.Eval,
    userMessageId: 'msg-user',
    userMessageMetadata: undefined,
  }) as never;

const input = () =>
  ({
    botPlatformContext: undefined,
    disabledPluginIds: [],
    discovery: {
      activeDeviceId: undefined,
      activeDeviceScope: undefined,
      agentPlugins: [],
      executionPlan: undefined,
      onlineDevices: [],
      tools: [],
      toolManifestMap: {},
      toolsEngine: undefined,
      toolsResult: { enabledToolIds: [] },
    },
    ephemeralUserMessage: undefined,
    evalMemory: { datasetId: 'ds-1', id: 'mem-1' },
    globalMemoryEnabled: false,
    hasMentionedAgents: false,
    loadHistoryMessages: async () => [],
    mentionedAgents: undefined,
    operationId: 'op-1',
    runAttachments: { audioList: [], fileList: [], imageList: [], videoList: [], warnings: [] },
    runFromHistory: false,
    throwIfExecutionAborted: async () => {},
  }) as never;

describe('prepareOperation parallel reads', () => {
  it('still fails the attempt when the eval persona read rejects', async () => {
    getPersonaDocument.mockRejectedValue(new Error('foreign eval memory'));

    await expect(prepareOperation(deps(), ctx(), input())).rejects.toThrow('foreign eval memory');
    expect(getPersonaDocument).toHaveBeenCalledOnce();
  });
});
