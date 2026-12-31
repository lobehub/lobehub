import { AuvManifest } from '@lobechat/builtin-tool-auv';
import { groupSupervisorToolIds } from '@lobechat/builtin-tools';
import { describe, expect, it } from 'vitest';

import { filterAllowedBuiltinTools } from './deviceTools';
import { areLibraryToolsMerged, resolveToolRules } from './resolveToolRules';
import type { ToolRuleRequest } from './types';

const request = (overrides: Partial<ToolRuleRequest> = {}): ToolRuleRequest => ({
  agent: { chatConfig: {}, plugins: ['my-plugin'] },
  executionTarget: 'sandbox',
  localExecutionReady: false,
  model: { canUseFC: true },
  ...overrides,
});

describe('resolveToolRules', () => {
  it('normalizes legacy chat config to agent mode while preserving custom mode, never deriving mode from the model', () => {
    expect(resolveToolRules(request()).toolMode).toBe('agent');
    expect(
      resolveToolRules(request({ agent: { chatConfig: { enableAgentMode: false }, plugins: [] } }))
        .toolMode,
    ).toBe('agent');
    expect(
      resolveToolRules(request({ agent: { chatConfig: { toolMode: 'custom' }, plugins: [] } }))
        .toolMode,
    ).toBe('custom');
    // A model without function calling keeps the stored mode; the tools
    // engine marks the tools incompatible instead.
    expect(resolveToolRules(request({ model: { canUseFC: false } })).toolMode).toBe('agent');
  });

  it('enables only the attachments tool when an oversized file is previewed', () => {
    expect(resolveToolRules(request()).rules['builtin-attachments']).toBe(false);

    const { rules } = resolveToolRules(request({ hasOversizedFiles: true }));
    expect(rules['builtin-attachments']).toBe(true);
    expect(rules['builtin-knowledge-base']).toBe(false);

    const chatMode = resolveToolRules(
      request({ agent: { chatConfig: { enableAgentMode: false } }, hasOversizedFiles: true }),
    );
    expect(chatMode.rules['builtin-attachments']).toBe(true);
  });

  it('normalizes legacy enableAgentMode=false to agent mode with activator and pinned tools', () => {
    const resolved = resolveToolRules(
      request({
        agent: { chatConfig: { enableAgentMode: false }, plugins: ['my-plugin'] },
        hasEnabledKnowledgeBases: true,
      }),
    );
    expect(resolved.allowExplicitActivation).toBe(true);
    expect(resolved.rules['my-plugin']).toBe(true);
    expect(resolved.rules['lobe-activator']).toBe(true);
    expect(resolved.rules['builtin-knowledge-base']).toBe(true);
    expect(resolved.rules['lobe-web-browsing']).toBe(true);
  });

  it('custom mode is exactly the pinned plugins', () => {
    const resolved = resolveToolRules(
      request({ agent: { chatConfig: { toolMode: 'custom' }, plugins: ['a', 'b'] } }),
    );
    expect(resolved.rules).toEqual({ a: true, b: true });
    expect(resolved.defaultToolIds).toEqual(['a', 'b']);
    expect(resolved.allowExplicitActivation).toBe(false);
  });

  it('agent mode enables pinned, runtime and always-on tools and opens the activator', () => {
    const resolved = resolveToolRules(
      request({ isGroupSupervisor: true, runtimePluginIds: ['scope-plugin'] }),
    );
    expect(resolved.allowExplicitActivation).toBe(true);
    expect(resolved.rules['my-plugin']).toBe(true);
    expect(resolved.rules['scope-plugin']).toBe(true);
    expect(resolved.rules['lobe-activator']).toBe(true);
    expect(resolved.rules['lobe-agent']).toBeUndefined();
    expect(resolved.rules['builtin-skill-store']).toBeUndefined();
    for (const id of groupSupervisorToolIds) {
      expect(resolved.rules[id]).toBe(true);
      expect(resolved.defaultToolIds).toContain(id);
    }
  });

  it('walls off pinned group orchestration tools unless the run is the verified supervisor', () => {
    const pinned = { chatConfig: {}, plugins: [...groupSupervisorToolIds] };

    const denied = resolveToolRules(request({ agent: pinned, isGroupSupervisor: false }));
    for (const id of groupSupervisorToolIds) {
      expect(denied.excludedIdentifiers.has(id)).toBe(true);
      expect(denied.defaultToolIds).not.toContain(id);
    }

    for (const isGroupSupervisor of [true, undefined]) {
      const kept = resolveToolRules(request({ agent: pinned, isGroupSupervisor }));
      for (const id of groupSupervisorToolIds) {
        expect(kept.excludedIdentifiers.has(id)).toBe(false);
        expect(kept.rules[id]).toBe(true);
      }
    }
  });

  it('offers image generation only when pinned on a tool-calling model without native output', () => {
    const pinned = { chatConfig: { enableAgentMode: false }, plugins: ['lobe-image-generation'] };
    expect(resolveToolRules(request({ agent: pinned })).rules['lobe-image-generation']).toBe(true);
    expect(
      resolveToolRules(request({ agent: pinned, model: { canUseFC: true, hasImageOutput: true } }))
        .rules['lobe-image-generation'],
    ).toBe(false);
    expect(
      resolveToolRules(request({ agent: pinned, model: { canUseFC: false } })).rules[
        'lobe-image-generation'
      ],
    ).toBe(false);
  });

  it('lets an agent with no bound knowledge base activate the tool to create one', () => {
    const unbound = resolveToolRules(request());
    // Not injected by default, but left in the discovery pool for the activator.
    expect(unbound.rules['builtin-knowledge-base']).toBe(false);
    expect(unbound.defaultToolIds).toContain('builtin-knowledge-base');
    expect(unbound.excludedIdentifiers.has('builtin-knowledge-base')).toBe(false);
    expect(unbound.allowExplicitActivation).toBe(true);
    // Other runtime-managed tools keep their walls.
    expect(unbound.excludedIdentifiers.has('lobe-user-memory')).toBe(true);

    expect(
      resolveToolRules(request({ hasEnabledKnowledgeBases: true })).rules['builtin-knowledge-base'],
    ).toBe(true);
    // A user's explicit disable still wins.
    const disabled = resolveToolRules(request({ disabledPluginIds: ['builtin-knowledge-base'] }));
    expect(disabled.excludedIdentifiers.has('builtin-knowledge-base')).toBe(true);
  });

  it('gates the sandbox, local and device tools on the execution target', () => {
    const sandbox = resolveToolRules(request({ executionTarget: 'sandbox' }));
    expect(sandbox.rules['lobe-cloud-sandbox']).toBe(true);
    expect(sandbox.rules['lobe-local-system']).toBe(false);

    const auto = resolveToolRules(request({ executionTarget: 'auto' }));
    expect(auto.rules['lobe-cloud-sandbox']).toBe(true);

    const localNotReady = resolveToolRules(request({ executionTarget: 'local' }));
    expect(localNotReady.rules['lobe-local-system']).toBe(false);
    expect(localNotReady.rules['builtin-browser']).toBe(false);

    const localReady = resolveToolRules(
      request({ executionTarget: 'local', localExecutionReady: true }),
    );
    expect(localReady.rules['lobe-local-system']).toBe(true);
    expect(localReady.rules['builtin-browser']).toBe(true);
    expect(localReady.rules['lobe-cloud-sandbox']).toBe(false);

    const disabledLocal = resolveToolRules(
      request({ disableLocalSystem: true, executionTarget: 'local', localExecutionReady: true }),
    );
    expect(disabledLocal.rules['lobe-local-system']).toBe(false);
  });

  it('enables the local tools on a picked device only once it is reachable behind a gateway', () => {
    const picked = request({
      device: { supportedTools: [] },
      executionTarget: 'device',
      localExecutionReady: true,
    });
    const enabled = (overrides: Partial<ToolRuleRequest> = {}) =>
      resolveToolRules({ ...picked, ...overrides }).rules['lobe-local-system'];
    expect(enabled()).toBe(true);
    expect(enabled({ localExecutionReady: false })).toBe(false);
    expect(enabled({ disableLocalSystem: true })).toBe(false);
    // The browser runtime has no gateway facts: it cannot run a tool on another machine.
    expect(enabled({ device: undefined })).toBe(false);
    // Nobody picked the device that `auto` found.
    expect(enabled({ executionTarget: 'auto' })).toBe(false);
  });

  it('offers the browser of the device, and of the sandbox only when the server says so', () => {
    const onDevice = (supportedTools: string[]) =>
      resolveToolRules(
        request({
          device: { supportedTools },
          deviceAccess: { canUseDevice: true, deviceLocked: true },
          executionTarget: 'device',
          localExecutionReady: true,
        }),
      );
    expect(onDevice(['builtin-browser']).rules['builtin-browser']).toBe(true);
    expect(onDevice([]).rules['builtin-browser']).toBe(false);

    const sandbox = request({ executionTarget: 'sandbox' });
    expect(resolveToolRules(sandbox).rules['builtin-browser']).toBe(false);
    expect(
      resolveToolRules({ ...sandbox, sandboxBrowserReady: true }).rules['builtin-browser'],
    ).toBe(true);
    // An outside sender's run stays walled off.
    expect(
      resolveToolRules({
        ...sandbox,
        deviceAccess: { canUseDevice: false, deviceLocked: false },
        sandboxBrowserReady: true,
      }).excludedIdentifiers.has('builtin-browser'),
    ).toBe(true);
  });

  it('offers the device picker only behind a gateway while a device decision remains', () => {
    // A persisted `device` target on a server without a gateway: the policy
    // allows a device, but nothing could dispatch to one.
    const noGateway = resolveToolRules(
      request({
        deviceAccess: { canUseDevice: true, deviceLocked: false },
        executionTarget: 'device',
      }),
    );
    expect(noGateway.rules['lobe-remote-device']).toBe(false);
    expect(noGateway.excludedIdentifiers.has('lobe-remote-device')).toBe(true);

    const open = resolveToolRules(
      request({
        device: { supportedTools: [AuvManifest.identifier] },
        deviceAccess: { canUseDevice: true, deviceLocked: false },
        executionTarget: 'device',
      }),
    );
    expect(open.rules['lobe-remote-device']).toBe(true);

    const locked = resolveToolRules(
      request({
        device: { supportedTools: [AuvManifest.identifier] },
        deviceAccess: { canUseDevice: true, deviceLocked: true },
        executionTarget: 'device',
      }),
    );
    expect(locked.rules['lobe-remote-device']).toBe(false);
    expect(locked.excludedIdentifiers.has('lobe-remote-device')).toBe(true);
    expect(locked.excludedIdentifiers.has('lobe-local-system')).toBe(false);
  });

  it('walls every device tool off for a run whose policy denies devices, gateway or not', () => {
    const denied = resolveToolRules(
      request({
        deviceAccess: { canUseDevice: false, deviceLocked: false },
        disabledPluginIds: ['my-plugin'],
        executionTarget: 'none',
      }),
    );
    expect([...denied.excludedIdentifiers]).toEqual(
      expect.arrayContaining([
        'my-plugin',
        'builtin-mcp-events',
        'lobe-local-system',
        'lobe-remote-device',
        'builtin-browser',
        AuvManifest.identifier,
      ]),
    );
    // Computer Use also disappears when the routed device does not support it.
    const unsupported = resolveToolRules(
      request({
        device: {},
        deviceAccess: { canUseDevice: true, deviceLocked: false },
        executionTarget: 'local',
      }),
    );
    expect(unsupported.excludedIdentifiers.has(AuvManifest.identifier)).toBe(true);
  });

  it('enables the message tool in bot conversations and search per the decision', () => {
    const bot = resolveToolRules(
      request({ isBotConversation: true, useApplicationBuiltinSearchTool: false }),
    );
    expect(bot.rules['lobe-message']).toBe(true);
    expect(bot.rules['lobe-web-browsing']).toBe(false);
    const off = resolveToolRules(request({ agent: { chatConfig: { searchMode: 'off' } } }));
    expect(off.rules['lobe-web-browsing']).toBe(false);
  });
});

describe('filterAllowedBuiltinTools', () => {
  const tools = [
    { identifier: 'lobe-local-system' },
    { identifier: 'lobe-remote-device' },
    { identifier: AuvManifest.identifier },
    { identifier: 'lobe-web-browsing' },
  ];
  it('keeps non-device tools and drops device tools per the walls', () => {
    const ids = (params: Parameters<typeof filterAllowedBuiltinTools>[1]) =>
      filterAllowedBuiltinTools(tools, params).map((t) => t.identifier);
    expect(ids({ canUseDevice: false, deviceLocked: false })).toEqual(['lobe-web-browsing']);
    expect(ids({ canUseDevice: true, deviceLocked: true })).toEqual([
      'lobe-local-system',
      AuvManifest.identifier,
      'lobe-web-browsing',
    ]);
    expect(ids({ canUseDevice: true, deviceLocked: false, supportedDeviceTools: [] })).toEqual([
      'lobe-local-system',
      'lobe-remote-device',
      'lobe-web-browsing',
    ]);
    expect(ids({ canUseDevice: true, deviceLocked: false, disableLocalSystem: true })).toEqual([
      'lobe-remote-device',
      'lobe-web-browsing',
    ]);
  });
});

describe('one tool for documents and knowledge bases', () => {
  const DOCUMENTS = 'lobe-agent-documents';
  const KNOWLEDGE = 'builtin-knowledge-base';

  it('merges for agent mode once the rollout is on', () => {
    expect(areLibraryToolsMerged({ enabled: true })).toBe(true);
    expect(areLibraryToolsMerged({ enabled: false })).toBe(false);
    expect(areLibraryToolsMerged({ chatConfig: { toolMode: 'custom' }, enabled: true })).toBe(
      false,
    );
  });

  it.each([DOCUMENTS, KNOWLEDGE])('keeps them apart when %s is turned off', (id) => {
    expect(areLibraryToolsMerged({ disabledPluginIds: [id], enabled: true })).toBe(false);
  });

  it('takes the knowledge-base tool out and gives its default to the merged one', () => {
    const merged = resolveToolRules(
      request({ hasEnabledKnowledgeBases: true, libraryToolsMerged: true }),
    );
    expect(merged.excludedIdentifiers.has(KNOWLEDGE)).toBe(true);
    expect(merged.excludedIdentifiers.has(DOCUMENTS)).toBe(false);
    expect(merged.rules[DOCUMENTS]).toBe(true);

    // Without a knowledge base it stays on demand, as both tools are today.
    const onDemand = resolveToolRules(request({ libraryToolsMerged: true }));
    expect(onDemand.rules[DOCUMENTS]).toBeUndefined();
    expect(onDemand.excludedIdentifiers.has(DOCUMENTS)).toBe(false);
  });

  it('changes nothing while it is off', () => {
    const { excludedIdentifiers, rules } = resolveToolRules(
      request({ hasEnabledKnowledgeBases: true }),
    );
    expect(excludedIdentifiers.has(KNOWLEDGE)).toBe(false);
    expect(rules[KNOWLEDGE]).toBe(true);
    expect(rules[DOCUMENTS]).toBeUndefined();
  });
});
