import { KnowledgeBaseManifest } from '@lobechat/builtin-tool-knowledge-base';
import { initialToolSelection } from '@lobechat/mecha';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentToolsEngine } from './index';

let mockHasEnabledKnowledgeBases = false;

vi.mock('@/services/runConnectors', () => ({ getRunConnectors: () => undefined }));
vi.mock('@/store/tool', () => ({
  getToolStoreState: () => ({
    agentConnectors: {},
    builtinSkills: [],
    builtinTools: [
      {
        identifier: KnowledgeBaseManifest.identifier,
        manifest: KnowledgeBaseManifest,
        type: 'builtin' as const,
      },
    ],
    composioServers: [],
    connectors: [],
    installedPlugins: [],
    lobehubSkillServers: [],
  }),
}));
vi.mock('@/store/serverConfig', () => ({ getServerConfigStoreState: () => undefined }));
vi.mock('@/store/agent', () => ({ getAgentStoreState: () => ({}) }));
vi.mock('@/store/agent/selectors', () => ({
  agentChatConfigSelectors: { currentChatConfig: () => ({}) },
  agentSelectors: {
    currentAgentConfig: () => ({ plugins: [] }),
    currentAgentVisibility: () => undefined,
    hasEnabledKnowledgeBases: () => mockHasEnabledKnowledgeBases,
  },
  chatConfigByIdSelectors: {
    getChatConfigById: () => () => ({}),
    getExecutionTargetById: () => () => 'none',
  },
}));
vi.mock('../isCanUseFC', () => ({ isCanUseFC: () => true }));

describe('the knowledge base tool on the first turn of a client run', () => {
  afterEach(() => {
    mockHasEnabledKnowledgeBases = false;
  });

  const firstTurnToolIds = () =>
    createAgentToolsEngine({ model: 'gpt-4', provider: 'openai' }).generateToolsDetailed({
      model: 'gpt-4',
      provider: 'openai',
      ...initialToolSelection(undefined, { enableAgentMode: true }),
    }).enabledToolIds;

  it('is on only when a knowledge base is linked, as on the server', () => {
    expect(firstTurnToolIds()).not.toContain(KnowledgeBaseManifest.identifier);

    mockHasEnabledKnowledgeBases = true;
    expect(firstTurnToolIds()).toContain(KnowledgeBaseManifest.identifier);
  });
});
