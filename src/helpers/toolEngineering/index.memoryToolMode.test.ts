import { MemoryManifest, resolveMemoryManifest } from '@lobechat/builtin-tool-memory';
import { describe, expect, it, vi } from 'vitest';

import { createAgentToolsEngine } from './index';

vi.mock('@/store/tool', () => ({
  getToolStoreState: () => ({
    agentConnectors: {},
    builtinSkills: [],
    builtinTools: [
      {
        identifier: MemoryManifest.identifier,
        manifest: MemoryManifest,
        resolveManifest: resolveMemoryManifest,
        type: 'builtin' as const,
      },
    ],
    composioServers: [],
    connectors: [],
    installedPlugins: [],
    lobehubSkillServers: [],
    uninstalledBuiltinTools: [],
    uninstalledBuiltinToolsReplica: { entries: {} },
  }),
}));
vi.mock('@/store/agent', () => ({
  getAgentStoreState: () => ({
    activeAgentId: 'agent-1',
    agentMap: { 'agent-1': { chatConfig: {}, plugins: [] } },
  }),
}));
vi.mock('@/store/aiInfra', () => ({
  aiModelSelectors: {
    isModelSupportImageOutput: () => () => false,
  },
  getAiInfraStoreState: () => ({}),
}));
vi.mock('@/store/serverConfig', () => ({ getServerConfigStoreState: () => undefined }));
vi.mock('@/store/user', () => ({
  useUserStore: { getState: () => ({}) },
}));
vi.mock('@/store/user/selectors', () => ({
  settingsSelectors: {
    defaultAgentConfig: () => ({ chatConfig: {} }),
    memoryEnabled: () => true,
  },
}));
vi.mock('../getSearchConfig', () => ({
  getSearchConfig: () => ({ useApplicationBuiltinSearchTool: false }),
}));
vi.mock('../isCanUseFC', () => ({ isCanUseFC: () => true }));
vi.mock('../toolAvailability', () => ({ isToolAvailableInCurrentEnv: () => true }));

// Chat mode has neither agent-management nor the activator, so the memory role must not send
// self-configuration requests there.
describe('createAgentToolsEngine memory role per run tool mode', () => {
  it.each([
    { enableAgentMode: false, routesToActivator: false },
    { enableAgentMode: true, routesToActivator: true },
  ])(
    'routes self-configuration to activateTools only in agent mode (agent mode $enableAgentMode)',
    ({ enableAgentMode, routesToActivator }) => {
      const memory = createAgentToolsEngine(
        { model: 'gpt-4', provider: 'openai' },
        undefined,
        {},
        {
          runAgent: { chatConfig: { enableAgentMode, memory: { enabled: true } }, plugins: [] },
          uninstalledBuiltinTools: [],
        },
      )
        .generateToolsDetailed({ model: 'gpt-4', provider: 'openai', toolIds: [] })
        .enabledManifests.find((m) => m.identifier === MemoryManifest.identifier);

      expect(memory).toBeDefined();
      expect(memory!.systemRole.includes('activateTools')).toBe(routesToActivator);
    },
  );
});
