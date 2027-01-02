import { RequestTrigger } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createRunFacts } from '../../runFacts';
import { prepareOperation } from '../operationPrep';

const { getLatestPersonaDocument, getPersonaDocument } = vi.hoisted(() => ({
  getLatestPersonaDocument: vi.fn(),
  getPersonaDocument: vi.fn(),
}));

vi.mock('@/database/models/userMemory/persona', () => ({
  UserPersonaModel: vi.fn(function () {
    return { getLatestPersonaDocument };
  }),
}));

vi.mock('@/server/services/agentEvalMemory', () => ({
  AgentEvalMemoryService: vi.fn(function () {
    return { getPersonaDocument };
  }),
}));

vi.mock('../operationSkillSet', () => ({
  buildOperationSkillSet: vi.fn(async () => ({ enabledSkills: [], skills: [] })),
  collectSelectedSkillIds: vi.fn(() => []),
}));

vi.mock('../persistSelectedContext', () => ({
  persistSelectedContext: vi.fn(async () => {}),
}));

vi.mock('../deferUnusedSkillsTool', () => ({
  deferUnusedSkillsTool: vi.fn(() => false),
}));

vi.mock('@/server/services/deviceGateway/workspaceInit', () => ({
  resolveWorkspaceInit: vi.fn(async () => ({ workspace: { instructions: [], skills: [] } })),
}));

vi.mock('@/database/models/expertise', () => ({
  ExpertiseModel: vi.fn(function () {
    return { listDomainsForAgent: vi.fn(async () => []) };
  }),
}));

vi.mock('@/server/services/agentSignal/expertiseSnapshot', () => ({
  buildExpertiseContextSnapshot: vi.fn(async () => undefined),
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

const baseCtx = (trigger: RequestTrigger) =>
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
    trigger,
    userMessageId: 'msg-user',
    userMessageMetadata: undefined,
  }) as never;

const baseInput = (overrides: Record<string, unknown> = {}) =>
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
    globalMemoryEnabled: true,
    hasMentionedAgents: false,
    loadHistoryMessages: async () => [],
    mentionedAgents: undefined,
    operationId: 'op-1',
    runAttachments: { audioList: [], fileList: [], imageList: [], videoList: [], warnings: [] },
    runFromHistory: false,
    throwIfExecutionAborted: async () => {},
    ...overrides,
  }) as never;

describe('prepareOperation persona identity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('includes persona id for user persona documents', async () => {
    getLatestPersonaDocument.mockResolvedValue({
      id: 'persona_row_1',
      persona: 'Prefers concise TypeScript examples.',
      tagline: 'TS engineer',
      version: 3,
    });

    const result = await prepareOperation(deps(), baseCtx(RequestTrigger.Chat), baseInput());

    expect(result.userMemory?.memories?.persona).toEqual({
      id: 'persona_row_1',
      narrative: 'Prefers concise TypeScript examples.',
      tagline: 'TS engineer',
    });
  });

  it('omits persona id for eval fixture personas', async () => {
    getPersonaDocument.mockResolvedValue({
      persona: 'Eval fixture persona narrative.',
      tagline: 'eval runner',
      version: 0,
    });

    const result = await prepareOperation(
      deps(),
      baseCtx(RequestTrigger.Eval),
      baseInput({ evalMemory: { datasetId: 'ds-1', id: 'mem-1' } }),
    );

    expect(result.userMemory?.memories?.persona).toEqual({
      narrative: 'Eval fixture persona narrative.',
      tagline: 'eval runner',
    });
    expect(result.userMemory?.memories?.persona).not.toHaveProperty('id');
  });
});
