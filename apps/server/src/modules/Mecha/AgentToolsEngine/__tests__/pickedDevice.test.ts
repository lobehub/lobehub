// @vitest-environment node
import { LocalSystemManifest } from '@lobechat/builtin-tool-local-system';
import { describe, expect, it } from 'vitest';

import { createServerAgentToolsEngine } from '../index';

const LOCAL_SYSTEM = LocalSystemManifest.identifier;

describe('local tools of a routed device', () => {
  // A computer shared into the workspace is stored as a `device` target, not `local`, even when
  // the picker shows it as "This computer". In `auto`, nobody picked the device.
  it.each([
    { enabled: true, target: 'local' as const },
    { enabled: true, target: 'device' as const },
    { enabled: false, target: 'auto' as const },
  ])('are on the first request for a $target target: $enabled', ({ enabled, target }) => {
    const engine = createServerAgentToolsEngine(
      { installedPlugins: [], isModelSupportToolUse: () => true },
      {
        agentConfig: { plugins: [] },
        canUseDevice: true,
        deviceContext: { autoActivated: true, deviceOnline: true, gatewayConfigured: true },
        executionPlan: { deviceId: 'device-001', kind: 'device', target },
        model: 'gpt-4',
        provider: 'openai',
      },
    );
    const input = { model: 'gpt-4', provider: 'openai', toolIds: [LOCAL_SYSTEM] };

    expect(engine.generateToolsDetailed(input).enabledToolIds.includes(LOCAL_SYSTEM)).toBe(enabled);
    // Where they are not, the activator can still load them.
    expect(
      engine.generateToolsDetailed({ ...input, context: { isExplicitActivation: true } })
        .enabledToolIds,
    ).toContain(LOCAL_SYSTEM);
  });
});
