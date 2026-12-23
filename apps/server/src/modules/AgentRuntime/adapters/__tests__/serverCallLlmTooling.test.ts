import { type AgentState, normalizeAgentState } from '@lobechat/agent-runtime';
import { LobeActivatorManifest } from '@lobechat/builtin-tool-activator';
import { CredsIdentifier, CredsManifest } from '@lobechat/builtin-tool-creds';
import { LocalSystemManifest } from '@lobechat/builtin-tool-local-system';
import { describe, expect, it } from 'vitest';

import { resolveServerCallLlmTooling } from '../serverCallLlmTooling';

const buildState = (
  state: Pick<
    AgentState,
    | 'binding'
    | 'operationToolSet'
    | 'plan'
    | 'principal'
    | 'toolExecutorMap'
    | 'toolManifestMap'
    | 'toolSourceMap'
    | 'tools'
  > = {},
): AgentState => state as AgentState;

const webBrowsing = {
  api: [{ description: 'Search the web', name: 'search', parameters: {} }],
  identifier: 'lobe-web-browsing',
  meta: { title: 'Web Browsing' },
  type: 'builtin',
} as unknown as NonNullable<AgentState['toolManifestMap']>[string];
const searchTool = {
  function: { name: 'lobe-web-browsing____search' },
  type: 'function',
} as unknown as NonNullable<AgentState['tools']>[number];

describe('resolveServerCallLlmTooling', () => {
  it('offers credential discovery before activation and the credential workflow afterwards', () => {
    const ctx = { operationId: 'op-1', stepIndex: 0 };
    const state = buildState({
      operationToolSet: {
        enabledToolIds: [LobeActivatorManifest.identifier],
        manifestMap: {
          [LobeActivatorManifest.identifier]: LobeActivatorManifest,
          [CredsIdentifier]: CredsManifest,
        },
        sourceMap: {},
        tools: [],
      },
    });
    const before = resolveServerCallLlmTooling(ctx, state);
    const discovery = before.toolDiscoveryConfig?.availableTools?.find(
      (tool) => tool.identifier === CredsIdentifier,
    );
    expect(discovery?.description).toContain('API keys');
    expect(before.resolved.promptManifestMap).not.toHaveProperty(CredsIdentifier);

    const after = resolveServerCallLlmTooling(
      { ...ctx, stepIndex: 1 },
      {
        ...state,
        activatedStepTools: [
          { activatedAtStep: 0, id: CredsIdentifier, manifest: CredsManifest, source: 'discovery' },
        ],
      },
    );
    for (const { name } of CredsManifest.api) {
      expect(
        before.resolved.promptManifestMap[LobeActivatorManifest.identifier].systemRole,
      ).not.toContain(name);
      expect(discovery?.description).not.toContain(name);
      expect(after.resolved.promptManifestMap[CredsIdentifier].systemRole).toContain(name);
    }
  });

  it.each([false, true])(
    'limits tools after mid-run device selection to the operation pool (allowed=%s)',
    (allowed) => {
      const callerTool = {
        type: 'function' as const,
        function: { name: 'lobe-client-fn____inspect' },
      };
      const result = resolveServerCallLlmTooling(
        { operationId: 'op-1', stepIndex: 0 },
        buildState({
          binding: { device: { id: 'device-1' } },
          plan: {
            execution: { kind: 'device-unrouted', reason: 'no-bound-device', target: 'device' },
          },
          operationToolSet: {
            enabledToolIds: ['lobe-client-fn'],
            executorMap: {},
            manifestMap: allowed ? { 'lobe-local-system': LocalSystemManifest } : {},
            sourceMap: { 'lobe-client-fn': 'client' },
            tools: [callerTool],
          },
        }),
      );
      expect(result.tools).toContainEqual(callerTool);
      expect(result.resolved.enabledToolIds.includes('lobe-local-system')).toBe(allowed);
      if (!allowed) expect(result.tools).toEqual([callerTool]);
      else expect(result.tools!.length).toBeGreaterThan(1);
    },
  );

  it('defers the local system functions when a device is already routed at start', () => {
    const result = resolveServerCallLlmTooling(
      { operationId: 'op-1', stepIndex: 0 },
      buildState({
        binding: { device: { id: 'device-1' } },
        plan: { execution: { deviceId: 'device-1', kind: 'device', target: 'local' } },
        operationToolSet: {
          enabledToolIds: ['lobe-activator'],
          manifestMap: { 'lobe-local-system': LocalSystemManifest },
          sourceMap: {},
          tools: [],
        },
      }),
    );
    expect(result.resolved.enabledToolIds).not.toContain('lobe-local-system');
    expect(result.toolDiscoveryConfig?.availableTools?.map((t) => t.identifier)).toEqual([
      'lobe-local-system',
    ]);
  });

  // Regression: `serverCallLlmContextBuilder` needs this to compute
  // `creds_sandbox_reachable` — `sandbox_enabled` alone (whether the
  // dedicated Cloud Sandbox tool is offered) doesn't tell it whether
  // `runCommand`/`execScript` will actually land in that sandbox or on a
  // routed device, so it must read the same single-track device gate the
  // rest of the run executors use.
  it('exposes the active device id when a device is routed for this run', () => {
    const result = resolveServerCallLlmTooling(
      { operationId: 'op-1', stepIndex: 0 },
      buildState({
        binding: { device: { id: 'device-1' } },
        plan: { execution: { deviceId: 'device-1', kind: 'device', target: 'device' } },
      }),
    );

    expect(result.activeDeviceId).toBe('device-1');
  });

  it('leaves the active device id undefined when no device is routed', () => {
    const result = resolveServerCallLlmTooling(
      { operationId: 'op-1', stepIndex: 0 },
      buildState({ plan: { execution: { kind: 'sandbox', target: 'sandbox' } } }),
    );

    expect(result.activeDeviceId).toBeUndefined();
  });

  // The state stores the tool set once, on the operation slot. This is the exit:
  // if the payload stops finding its tools here, the model loses them entirely.
  it('resolves the tools from the operation slot alone', () => {
    const result = resolveServerCallLlmTooling(
      { operationId: 'op-1', stepIndex: 0 },
      buildState({
        operationToolSet: {
          enabledToolIds: ['lobe-web-browsing'],
          executorMap: {},
          manifestMap: { 'lobe-web-browsing': webBrowsing },
          sourceMap: { 'lobe-web-browsing': 'builtin' },
          tools: [searchTool],
        },
      }),
    );

    expect(result.tools).toEqual([searchTool]);
    expect(result.resolved.enabledToolIds).toEqual(['lobe-web-browsing']);
  });

  // An operation that started before the slot existed keeps its tool set in the
  // legacy top-level mirrors; the load path lifts them and the payload is the same.
  it('still resolves the tools of a pre-slot operation', () => {
    const legacy = buildState({
      toolExecutorMap: {},
      toolManifestMap: { 'lobe-web-browsing': webBrowsing },
      toolSourceMap: { 'lobe-web-browsing': 'builtin' },
      tools: [searchTool],
    });

    expect(
      resolveServerCallLlmTooling({ operationId: 'op-1', stepIndex: 0 }, legacy).tools,
    ).toEqual([searchTool]);
    expect(
      resolveServerCallLlmTooling(
        { operationId: 'op-1', stepIndex: 0 },
        normalizeAgentState(legacy),
      ).tools,
    ).toEqual([searchTool]);
  });

  it('keeps toolDiscoveryConfig stable across mid-operation tool activations', () => {
    const ctx = { operationId: 'op-1', stepIndex: 0 };
    const state = buildState({
      operationToolSet: {
        enabledToolIds: [LobeActivatorManifest.identifier],
        manifestMap: {
          [LobeActivatorManifest.identifier]: LobeActivatorManifest,
          [CredsIdentifier]: CredsManifest,
          'lobe-web-browsing': webBrowsing,
        },
        sourceMap: {},
        tools: [],
      },
    });

    const before = resolveServerCallLlmTooling(ctx, state);
    const after = resolveServerCallLlmTooling(
      { ...ctx, stepIndex: 1 },
      {
        ...state,
        activatedStepTools: [
          {
            activatedAtStep: 0,
            id: 'lobe-web-browsing',
            manifest: webBrowsing,
            source: 'discovery',
          },
        ],
      },
    );

    expect(after.resolved.enabledToolIds).toContain('lobe-web-browsing');
    expect(after.toolDiscoveryConfig).toEqual(before.toolDiscoveryConfig);

    const forcedFinish = resolveServerCallLlmTooling(
      { ...ctx, stepIndex: 2 },
      {
        ...state,
        activatedStepTools: [
          {
            activatedAtStep: 0,
            id: 'lobe-web-browsing',
            manifest: webBrowsing,
            source: 'discovery',
          },
        ],
        forceFinish: true,
      },
    );

    expect(forcedFinish.toolDiscoveryConfig).toBeUndefined();
  });

  it('leaves the active device id undefined with no binding at all', () => {
    const result = resolveServerCallLlmTooling({ operationId: 'op-1', stepIndex: 0 }, buildState());

    expect(result.activeDeviceId).toBeUndefined();
  });

  it('keeps the shell of a deferred builtin-skills and restores its skill APIs once activated', () => {
    const api = (name: string) => ({ description: name, name, parameters: {} });
    const shellManifest = {
      api: [api('runCommand'), api('exportFile')],
      identifier: 'builtin-skills',
      meta: { title: 'Skills' },
      systemRole: 'shell only',
      type: 'builtin' as const,
    };
    const fullManifest = {
      ...shellManifest,
      api: [api('activateSkill'), ...shellManifest.api],
      systemRole: 'full',
    };
    const ctx = { operationId: 'op-1', stepIndex: 0 };
    const state = buildState({
      operationToolSet: {
        deferredManifestMap: { 'builtin-skills': fullManifest },
        enabledToolIds: [LobeActivatorManifest.identifier, 'builtin-skills'],
        manifestMap: {
          [LobeActivatorManifest.identifier]: LobeActivatorManifest,
          [CredsIdentifier]: CredsManifest,
          'builtin-skills': shellManifest,
        },
        sourceMap: { 'builtin-skills': 'builtin' },
        tools: [
          { function: { name: 'builtin-skills____runCommand' }, type: 'function' },
          { function: { name: 'builtin-skills____exportFile' }, type: 'function' },
        ] as unknown as NonNullable<AgentState['tools']>,
      },
    });

    const before = resolveServerCallLlmTooling(ctx, state);
    expect(before.tools?.map((tool) => tool.function.name)).toEqual([
      'builtin-skills____runCommand',
      'builtin-skills____exportFile',
    ]);
    expect(before.resolved.promptManifestMap['builtin-skills']).toEqual(shellManifest);
    // A deferred tool is promoted by the runtime, never offered for activation.
    expect(before.toolDiscoveryConfig?.availableTools?.map((tool) => tool.identifier)).toEqual([
      CredsIdentifier,
    ]);

    const after = resolveServerCallLlmTooling(
      { ...ctx, stepIndex: 1 },
      {
        ...state,
        activatedStepTools: [
          { activatedAtStep: 0, id: 'builtin-skills', manifest: fullManifest, source: 'discovery' },
        ],
      },
    );
    expect(after.resolved.promptManifestMap['builtin-skills']).toEqual(fullManifest);
    expect(after.tools?.map((tool) => tool.function.name)).toEqual([
      'builtin-skills____runCommand',
      'builtin-skills____exportFile',
      'builtin-skills____activateSkill',
    ]);
  });

  describe('runs that cannot wait for a person', () => {
    const channel = {
      api: [
        { description: 'Post a credential card', name: 'requestCredential', parameters: {} },
        { description: 'Read the conversation', name: 'readMessages', parameters: {} },
      ],
      identifier: 'lobe-channel',
      meta: { title: 'Channel' },
      systemRole: 'Channel guide',
      type: 'builtin',
    } as unknown as NonNullable<AgentState['toolManifestMap']>[string];

    const credsActivated = (
      userIntervention?: AgentState['userInterventionConfig'],
      { inChannel = false }: { inChannel?: boolean } = {},
    ) =>
      ({
        activatedStepTools: [
          { activatedAtStep: 0, id: CredsIdentifier, manifest: CredsManifest, source: 'discovery' },
        ],
        operationToolSet: {
          enabledToolIds: [
            LobeActivatorManifest.identifier,
            ...(inChannel ? ['lobe-channel'] : []),
          ],
          manifestMap: {
            [LobeActivatorManifest.identifier]: LobeActivatorManifest,
            [CredsIdentifier]: CredsManifest,
            ...(inChannel && { 'lobe-channel': channel }),
          },
          sourceMap: {},
          tools: inChannel
            ? channel.api.map((api: { name: string }) => ({
                function: { name: `lobe-channel____${api.name}` },
                type: 'function',
              }))
            : [],
        },
        ...(userIntervention && { principal: { policy: { userIntervention } } }),
      }) as unknown as AgentState;

    const alwaysApis = CredsManifest.api
      .filter((api) => api.humanIntervention === 'always')
      .map((api) => api.name);
    const toolNames = (result: ReturnType<typeof resolveServerCallLlmTooling>) =>
      (result.tools ?? []).map((tool) => tool.function.name);

    it('has a creds API that always needs a person', () => {
      expect(alwaysApis).toContain('requestCredsInput');
    });

    it.each([
      { approvalMode: 'headless' as const },
      { approvalMode: 'manual' as const, unattended: true },
    ])('drops always-intervention APIs, including ones activated mid-run (%o)', (config) => {
      const result = resolveServerCallLlmTooling(
        { operationId: 'op-1', stepIndex: 1 },
        credsActivated(config),
      );
      const names = toolNames(result);
      for (const api of alwaysApis)
        expect(names.some((name) => name.endsWith(`____${api}`))).toBe(false);
      expect(names.some((name) => name.endsWith('____injectCredsToSandbox'))).toBe(true);
      const creds = result.resolved.promptManifestMap[CredsIdentifier];
      expect(creds.api.map((api) => api.name)).not.toContain('requestCredsInput');
      // The instructions carry the saved credential list; without them the run guesses keys.
      expect(creds.systemRole).toContain('{{CREDS_LIST}}');
      // lobe-creds rewrites its own instructions for the run, so nothing points at the form.
      expect(creds.systemRole).not.toContain('requestCredsInput');
      expect(creds.systemRole).not.toContain('<unavailable_apis>');
      expect(creds.systemRole).toContain("LobeHub's credential settings");
    });

    it("points a Channel run at the Channel's credential card instead of the form", () => {
      const result = resolveServerCallLlmTooling(
        { operationId: 'op-1', stepIndex: 1 },
        credsActivated({ approvalMode: 'headless' }, { inChannel: true }),
      );
      expect(toolNames(result)).toContain('lobe-channel____requestCredential');
      expect(toolNames(result).some((name) => name.endsWith('____requestCredsInput'))).toBe(false);

      const creds = result.resolved.promptManifestMap[CredsIdentifier];
      expect(creds.systemRole).toContain('{{CREDS_LIST}}');
      expect(creds.systemRole).toContain("the Channel's credential card (`requestCredential`)");
      expect(creds.systemRole).not.toContain('requestCredsInput');
      expect(creds.systemRole).not.toContain('<unavailable_apis>');
    });

    it('keeps them when a person can answer', () => {
      const names = toolNames(
        resolveServerCallLlmTooling(
          { operationId: 'op-1', stepIndex: 1 },
          credsActivated({ approvalMode: 'manual' }),
        ),
      );
      expect(names.some((name) => name.endsWith('____requestCredsInput'))).toBe(true);
    });
  });
});
