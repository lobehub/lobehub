// @vitest-environment node
import { MemoryManifest } from '@lobechat/builtin-tool-memory';
import { describe, expect, it } from 'vitest';

import { createServerAgentToolsEngine } from '../index';
import type { ServerAgentToolsContext } from '../types';

const context: ServerAgentToolsContext = {
  installedPlugins: [],
  isModelSupportToolUse: () => true,
};

// Chat mode has neither agent-management nor the activator, so the memory role must not send
// self-configuration requests there.
describe('memory role per run tool mode', () => {
  it.each([
    { enableAgentMode: false, routesToActivator: false },
    { enableAgentMode: true, routesToActivator: true },
  ])(
    'routes self-configuration to activateTools only in agent mode (agent mode $enableAgentMode)',
    ({ enableAgentMode, routesToActivator }) => {
      const memory = createServerAgentToolsEngine(context, {
        agentConfig: { chatConfig: { enableAgentMode }, plugins: [] },
        globalMemoryEnabled: true,
        manifestContext: {},
        model: 'gpt-4',
        provider: 'openai',
      })
        .generateToolsDetailed({ model: 'gpt-4', provider: 'openai', toolIds: [] })
        .enabledManifests.find((m) => m.identifier === MemoryManifest.identifier);

      expect(memory).toBeDefined();
      expect(memory!.systemRole.includes('activateTools')).toBe(routesToActivator);
    },
  );
});
