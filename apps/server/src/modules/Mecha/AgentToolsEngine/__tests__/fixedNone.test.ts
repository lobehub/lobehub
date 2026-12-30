// @vitest-environment node
import { CloudSandboxManifest } from '@lobechat/builtin-tool-cloud-sandbox';
import { RemoteDeviceManifest } from '@lobechat/builtin-tool-remote-device';
import { describe, expect, it } from 'vitest';

import { createServerAgentToolsEngine } from '../index';
import type { ServerAgentToolsContext } from '../types';

const context: ServerAgentToolsContext = {
  installedPlugins: [],
  isModelSupportToolUse: () => true,
};

const enabledToolIds = (executionTargetSelectionPolicy?: 'fixed' | 'member') =>
  createServerAgentToolsEngine(context, {
    agentConfig: {
      agencyConfig: { executionTarget: 'none', executionTargetSelectionPolicy },
      plugins: [RemoteDeviceManifest.identifier],
    },
    canUseDevice: true,
    deviceContext: { gatewayConfigured: true },
    model: 'gpt-4',
    provider: 'openai',
  }).generateToolsDetailed({
    model: 'gpt-4',
    provider: 'openai',
    toolIds: [RemoteDeviceManifest.identifier],
  }).enabledToolIds;

// A built-in agent's `none` falls back to `auto`; only a fixed contract (the
// goal supervisor) keeps a run with no device and no sandbox.
describe('a stored none target', () => {
  it('keeps a fixed contract without a device or the sandbox', () => {
    const ids = enabledToolIds('fixed');
    expect(ids).not.toContain(RemoteDeviceManifest.identifier);
    expect(ids).not.toContain(CloudSandboxManifest.identifier);
  });

  it('falls back to auto for a member-switchable agent', () => {
    const ids = enabledToolIds('member');
    expect(ids).toContain(RemoteDeviceManifest.identifier);
    expect(ids).toContain(CloudSandboxManifest.identifier);
  });
});
