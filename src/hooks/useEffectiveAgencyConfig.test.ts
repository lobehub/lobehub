import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { useDeviceStore } from '@/store/device';
import { DEVICE_LIST_KEY } from '@/store/device/projection';
import { useUserStore } from '@/store/user';

import { useEffectiveAgencyConfig } from './useEffectiveAgencyConfig';

const constState = vi.hoisted(() => ({
  deviceGateway: true,
  gatewayMode: true,
  isDesktop: false,
  sandbox: 'unconfigured' as 'market' | 'onlyboxes' | 'unconfigured',
  trustedClient: true,
}));
vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get isDesktop() {
    return constState.isDesktop;
  },
}));
vi.mock('@/helpers/gatewayMode', () => ({
  getGatewayServerConfig: () => ({
    deviceGatewayConfigured: constState.deviceGateway,
    enableMarketTrustedClient: constState.trustedClient,
    sandbox: constState.sandbox,
  }),
  useIsGatewayModeEnabled: () => constState.gatewayMode,
}));

const managementAccess = vi.hoisted(() => ({
  canManageAgent: false,
  isAccessLoading: false,
}));

vi.mock('@/features/ResourcePermission/useAgentManagementAccess', () => ({
  useAgentManagementAccess: () => managementAccess,
}));

const topicState = vi.hoisted(() => ({
  activeTopicId: 'topic-1',
  topic: undefined as
    | {
        agentId?: string;
        metadata?: {
          boundDeviceId?: string;
          harness?: 'go-v1';
          runningOperation?: { engine?: 'go-v1' };
          projectSandboxFallback?: boolean;
          workingDirectory?: string;
        };
        projectId?: string;
        projectWorkingDirectoryId?: string;
      }
    | undefined,
}));
const chatSelectors = vi.hoisted(() => [] as ((s: typeof topicState) => unknown)[]);
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: typeof topicState) => unknown) => {
    chatSelectors.push(selector);
    return selector(topicState);
  },
}));
vi.mock('@/store/chat/selectors', () => ({
  topicSelectors: {
    getTopicById: (id: string) => (s: typeof topicState) =>
      id === s.activeTopicId ? s.topic : undefined,
  },
}));

vi.mock('@/store/agent', () => ({ useAgentStore: vi.fn() }));
vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgencyConfigById:
      (id: string) => (s: { agentMap: Record<string, { agencyConfig?: unknown }> }) =>
        s.agentMap[id]?.agencyConfig,
    getAgentById:
      (id: string) =>
      (s: {
        agentMap: Record<string, { visibility?: 'private' | 'public'; workspaceId?: string }>;
      }) =>
        s.agentMap[id],
    getAgentModelById: (id: string) => (s: { agentMap: Record<string, { model?: string }> }) =>
      s.agentMap[id]?.model ?? 'gpt-4o',
  },
}));
vi.mock('@/store/user', () => ({ useUserStore: vi.fn() }));
vi.mock('@/store/user/selectors', () => ({
  workspaceUserSettingsSelectors: {
    agentDeviceOverrideById:
      (id: string) =>
      (s: { workspaceUserPreference: { agentDeviceOverrides?: Record<string, unknown> } }) =>
        s.workspaceUserPreference.agentDeviceOverrides?.[id],
  },
}));

const mockedUseAgentStore = vi.mocked(useAgentStore);
const mockedUseUserStore = vi.mocked(useUserStore);

const sharedConfig = { boundDeviceId: 'creator-device', executionTarget: 'device' as const };

const setupStores = ({
  agencyConfig = sharedConfig as unknown,
  fetchedPreference,
  isLoading = false,
  override,
  visibility,
  workspaceId,
}: {
  agencyConfig?: unknown;
  /** SWR response data — `undefined` = not yet resolved, `null` = no server row. */
  fetchedPreference?: unknown;
  isLoading?: boolean;
  override?: unknown;
  visibility?: 'private' | 'public';
  workspaceId?: string;
} = {}) => {
  const agentState = { agentMap: { 'agent-1': { agencyConfig, visibility, workspaceId } } };
  const userState = {
    useFetchWorkspaceUserPreference: () => ({ data: fetchedPreference, isLoading }),
    workspaceUserPreference: { agentDeviceOverrides: override ? { 'agent-1': override } : {} },
  };
  mockedUseAgentStore.mockImplementation((selector: any) => selector(agentState));
  mockedUseUserStore.mockImplementation((selector: any) => selector(userState));
};

describe('useEffectiveAgencyConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatSelectors.length = 0;
    topicState.topic = undefined;
    managementAccess.canManageAgent = false;
    managementAccess.isAccessLoading = false;
    constState.gatewayMode = true;
    constState.isDesktop = false;
    constState.sandbox = 'unconfigured';
    constState.deviceGateway = true;
    constState.trustedClient = true;
    useDeviceStore.setState({ deviceListMap: {} });
  });

  it('returns the shared config as-is for personal agents, ignoring any override', () => {
    setupStores({ override: { boundDeviceId: 'my-device', executionTarget: 'device' } });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.agencyConfig).toEqual(sharedConfig);
    expect(result.current.workspaceScoped).toBe(false);
  });

  it('merges the owner override over the shared config for a private workspace agent', () => {
    setupStores({
      override: { boundDeviceId: 'my-device', executionTarget: 'local' },
      visibility: 'private',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.agencyConfig).toEqual({
      boundDeviceId: 'my-device',
      executionTarget: 'local',
    });
    expect(result.current.workspaceScoped).toBe(false);
  });

  it('falls back to the shared config when a workspace agent has no override', () => {
    setupStores({ workspaceId: 'ws-1' });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.agencyConfig).toEqual(sharedConfig);
    expect(result.current.workspaceScoped).toBe(true);
  });

  // The owner's own `local` / this-machine pick also lives in the per-user
  // override (the shared row must never reference a personal device — the
  // server rejects it), so it must merge back even on a private Workspace
  // Agent, with the member policy stripped for the owner's own surfaces.
  it("applies the owner's override and strips the policy while the Workspace Agent is private", () => {
    setupStores({
      agencyConfig: {
        boundDeviceId: 'shared-device',
        executionTarget: 'device',
        executionTargetSelectionPolicy: 'fixed',
      },
      override: { boundDeviceId: 'owner-desktop', executionTarget: 'local' },
      visibility: 'private',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current).toEqual({
      agencyConfig: { boundDeviceId: 'owner-desktop', executionTarget: 'local' },
      canDisplayExecutionTarget: true,
      canSelectExecutionTarget: true,
      executionTargetOverridden: true,
      isPreferenceLoading: false,
      topicDeviceUnknown: false,
      workspaceScoped: false,
    });
  });

  it('waits for the preference fetch even when the caller manages the agent', () => {
    setupStores({
      agencyConfig: { executionTarget: 'device' },
      isLoading: true,
      visibility: 'private',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.isPreferenceLoading).toBe(true);
    expect(result.current.canDisplayExecutionTarget).toBe(false);
  });

  // A public Workspace Agent has ONE target: a manager's stale personal pick
  // must not show (or run) anywhere but the shared row.
  it("ignores the author's or Workspace admin's personal override on a public Workspace Agent", () => {
    managementAccess.canManageAgent = true;
    setupStores({
      agencyConfig: {
        boundDeviceId: 'shared-device',
        executionTarget: 'device',
        executionTargetSelectionPolicy: 'fixed',
      },
      override: { boundDeviceId: 'manager-desktop', executionTarget: 'local' },
      visibility: 'public',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current).toEqual({
      agencyConfig: { boundDeviceId: 'shared-device', executionTarget: 'device' },
      canDisplayExecutionTarget: true,
      canSelectExecutionTarget: true,
      executionTargetOverridden: false,
      isPreferenceLoading: false,
      topicDeviceUnknown: false,
      workspaceScoped: false,
    });
  });

  // A fixed policy constrains members, not the shared default: the author or a
  // Workspace admin must still be able to repoint it (e.g. off a deleted or
  // offline device) from the profile picker.
  it("keeps a fixed public Workspace Agent's target selectable for its author or admin", () => {
    managementAccess.canManageAgent = true;
    setupStores({
      agencyConfig: { ...sharedConfig, executionTargetSelectionPolicy: 'fixed' },
      visibility: 'public',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1', { topicId: null }));

    expect(result.current.agencyConfig).toEqual(sharedConfig);
    expect(result.current.canSelectExecutionTarget).toBe(true);
    expect(result.current.executionTargetOverridden).toBe(false);
  });

  it('shows a read-only execution summary when an ordinary member is fixed to the shared target', () => {
    setupStores({
      agencyConfig: {
        boundDeviceId: 'shared-device',
        executionTarget: 'device',
        executionTargetSelectionPolicy: 'fixed',
      },
      visibility: 'public',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current).toMatchObject({
      canDisplayExecutionTarget: true,
      canSelectExecutionTarget: false,
    });
  });

  // The bug behind "channel 里每个人看到的运行设备不同": every member of a
  // public Workspace Agent must resolve the same device.
  it("ignores a member's personal override on a public Workspace Agent", () => {
    setupStores({
      override: { boundDeviceId: 'japan-node', executionTarget: 'device' },
      visibility: 'public',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.agencyConfig).toEqual(sharedConfig);
    expect(result.current.executionTargetOverridden).toBe(false);
    expect(result.current.workspaceScoped).toBe(true);
  });

  it("reports the owner's own pick on a private Workspace Agent as an override", () => {
    setupStores({
      override: { boundDeviceId: 'my-device', executionTarget: 'device' },
      visibility: 'private',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.executionTargetOverridden).toBe(true);
  });

  it('does not report an override that a fixed policy shelves for a member', () => {
    setupStores({
      agencyConfig: { ...sharedConfig, executionTargetSelectionPolicy: 'fixed' },
      override: { boundDeviceId: 'my-device', executionTarget: 'device' },
      visibility: 'public',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.agencyConfig?.boundDeviceId).toBe('creator-device');
    expect(result.current.executionTargetOverridden).toBe(false);
  });

  it('never reports an override for a personal agent or a device-only override', () => {
    setupStores({ override: { boundDeviceId: 'my-device', executionTarget: 'device' } });
    expect(
      renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current
        .executionTargetOverridden,
    ).toBe(false);

    setupStores({ override: { boundDeviceId: 'my-device' }, workspaceId: 'ws-1' });
    expect(
      renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current
        .executionTargetOverridden,
    ).toBe(false);
  });

  it('reports preference loading only for workspace agents', () => {
    setupStores({ isLoading: true, workspaceId: 'ws-1' });
    const workspaceResult = renderHook(() => useEffectiveAgencyConfig('agent-1'));
    expect(workspaceResult.result.current.isPreferenceLoading).toBe(true);
    expect(workspaceResult.result.current.canDisplayExecutionTarget).toBe(false);
    expect(workspaceResult.result.current.canSelectExecutionTarget).toBe(false);

    setupStores({ isLoading: true });
    const personalResult = renderHook(() => useEffectiveAgencyConfig('agent-1'));
    expect(personalResult.result.current.isPreferenceLoading).toBe(false);
  });

  it('prefers the SWR preference over the (possibly stale) store bucket', () => {
    // Switch-back window: SWR serves the cached CURRENT workspace preference
    // while the un-keyed store bucket still holds the previous workspace's.
    setupStores({
      fetchedPreference: {
        agentDeviceOverrides: {
          'agent-1': { boundDeviceId: 'my-device', executionTarget: 'device' },
        },
      },
      override: { boundDeviceId: 'stale-other-ws-device', executionTarget: 'device' },
      visibility: 'private',
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.agencyConfig?.boundDeviceId).toBe('my-device');
  });

  it('treats a null SWR response (no server row) as no override', () => {
    setupStores({
      fetchedPreference: null,
      override: { boundDeviceId: 'stale-other-ws-device', executionTarget: 'device' },
      workspaceId: 'ws-1',
    });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.agencyConfig).toEqual(sharedConfig);
  });

  it('pins the conversation device without changing the agent default', () => {
    setupStores();
    topicState.topic = {
      agentId: 'agent-1',
      metadata: { boundDeviceId: 'project-device' },
      projectWorkingDirectoryId: 'directory-1',
    };
    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));
    expect(result.current.agencyConfig?.boundDeviceId).toBe('project-device');
    expect(result.current.canSelectExecutionTarget).toBe(false);
    const defaults = renderHook(() => useEffectiveAgencyConfig('agent-1', { topicId: null }));
    expect(defaults.result.current.agencyConfig).toEqual(sharedConfig);
    expect(sharedConfig.boundDeviceId).toBe('creator-device');
  });

  // Regression (T-14984): a project conversation that fell back to the sandbox
  // from the agent's offline device still showed that device as its target.
  it("runs a fallen-back project conversation in the sandbox, not on the agent's device", () => {
    const claudeCode = { ...sharedConfig, heterogeneousProvider: { type: 'claude-code' } };
    setupStores({ agencyConfig: claudeCode });
    topicState.topic = { agentId: 'agent-1', projectId: 'project-1' };
    useDeviceStore.setState({
      deviceListMap: { [DEVICE_LIST_KEY]: [{ deviceId: 'creator-device', online: false }] as any },
    });
    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));
    expect(result.current.agencyConfig?.executionTarget).toBe('sandbox');

    // Lin (11-27): with its device online it runs there, in its own working directory.
    useDeviceStore.setState({
      deviceListMap: { [DEVICE_LIST_KEY]: [{ deviceId: 'creator-device', online: true }] as any },
    });
    expect(
      renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig
        ?.executionTarget,
    ).toBe('device');
    // …unless its run already fell back to the sandbox.
    topicState.topic = {
      agentId: 'agent-1',
      metadata: { projectSandboxFallback: true },
      projectId: 'project-1',
    };
    expect(
      renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig
        ?.executionTarget,
    ).toBe('sandbox');
    useDeviceStore.setState({
      deviceListMap: { [DEVICE_LIST_KEY]: [{ deviceId: 'creator-device', online: false }] as any },
    });

    // One that already ran on a machine, and a regular agent, keep their target.
    topicState.topic = {
      agentId: 'agent-1',
      metadata: { boundDeviceId: 'creator-device' },
      projectId: 'project-1',
    };
    expect(
      renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig
        ?.executionTarget,
    ).toBe('device');
    setupStores();
    topicState.topic = { agentId: 'agent-1', projectId: 'project-1' };
    expect(
      renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig
        ?.executionTarget,
    ).toBe('device');
  });

  // Regression: a cwd with no recorded machine fell back to the agent default
  // device, and the picker presented that device as the topic's own.
  it('reports a conversation cwd whose machine was never recorded', () => {
    setupStores();
    topicState.topic = { agentId: 'agent-1', metadata: { workingDirectory: '/Users/other/repo' } };
    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));
    expect(result.current.topicDeviceUnknown).toBe(true);
    expect(result.current.agencyConfig).toEqual(sharedConfig);
    topicState.topic = {
      agentId: 'agent-1',
      metadata: { boundDeviceId: 'dev-a', workingDirectory: '/Users/other/repo' },
    };
    expect(renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current).toMatchObject({
      topicDeviceUnknown: false,
    });
  });

  // Regression: agent-level callers (sidebar project groups) re-rendered on
  // every topic switch because the active topic was selected unconditionally.
  it('does not depend on the active topic when the caller passes an explicit topic', () => {
    setupStores();

    renderHook(() => useEffectiveAgencyConfig('agent-1', { topicId: null }));

    expect(chatSelectors.length).toBeGreaterThan(0);
    for (const selector of chatSelectors) {
      expect(selector({ ...topicState, activeTopicId: 'topic-a' })).toBe(
        selector({ ...topicState, activeTopicId: 'topic-b' }),
      );
    }
  });

  describe('web default device', () => {
    const device = (deviceId: string, over: Record<string, unknown> = {}) => ({
      deviceId,
      identitySource: 'machine-id',
      online: true,
      scope: 'personal',
      ...over,
    });
    const setDevices = (devices: ReturnType<typeof device>[]) =>
      useDeviceStore.setState({ deviceListMap: { [DEVICE_LIST_KEY]: devices as any } });

    it('keeps the old device until a live legacy operation settles on an upgraded topic', () => {
      setupStores({ agencyConfig: {} });
      topicState.topic = { metadata: { harness: 'go-v1', runningOperation: {} } };
      useDeviceStore.setState({
        deviceListMap: {
          [DEVICE_LIST_KEY]: [device('old')] as any,
          'go-v1': [device('new')] as any,
        },
      });
      const { result, rerender } = renderHook(() => useEffectiveAgencyConfig('agent-1'));
      expect(result.current.agencyConfig?.boundDeviceId).toBe('old');
      topicState.topic = { metadata: { harness: 'go-v1' } };
      rerender();
      expect(result.current.agencyConfig?.boundDeviceId).toBe('new');
    });

    it("binds a personal agent with no stored target to the user's only online own device", () => {
      setupStores({ agencyConfig: {} });
      setDevices([device('laptop'), device('old-pc', { online: false })]);

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({
        boundDeviceId: 'laptop',
        executionTarget: 'device',
      });
    });

    it('leaves the target unset when no own device is online', () => {
      setupStores({ agencyConfig: {} });
      // offline, and a persisted row whose presence the server has not confirmed
      setDevices([
        device('laptop', { online: false }),
        device('desktop', { online: false, onlineUnknown: true }),
      ]);

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({});
    });

    it('leaves the target unset when Gateway Mode is off', () => {
      // Sends then run in the browser, which no device can serve.
      constState.gatewayMode = false;
      setupStores({ agencyConfig: {} });
      setDevices([device('laptop')]);

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({});
    });

    it('leaves the target unset with several own devices online, so the user picks', () => {
      setupStores({ agencyConfig: {} });
      setDevices([device('laptop'), device('desktop')]);

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({});
    });

    it('does not count managed cloud devices or workspace devices as own', () => {
      setupStores({ agencyConfig: {} });
      setDevices([
        device('laptop'),
        device('cloud', { identitySource: 'managed-cloud-device' }),
        device('shared', { scope: 'workspace' }),
      ]);

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toMatchObject({ boundDeviceId: 'laptop' });
    });

    it('keeps an explicit pick, a workspace agent and the desktop default', () => {
      setDevices([device('laptop')]);

      setupStores({ agencyConfig: { executionTarget: 'none' } });
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({ executionTarget: 'none' });

      setupStores({ agencyConfig: {}, workspaceId: 'ws-1' });
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({});

      constState.isDesktop = true;
      setupStores({ agencyConfig: {} });
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({});
    });
  });

  describe('web default sandbox', () => {
    beforeEach(() => {
      constState.sandbox = 'market';
    });

    it('runs an agent with no stored target in the cloud sandbox', () => {
      setupStores({ agencyConfig: {} });

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({ executionTarget: 'sandbox' });
    });

    it('applies to a workspace agent with no stored target too', () => {
      setupStores({ agencyConfig: {}, workspaceId: 'ws-1' });

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({ executionTarget: 'sandbox' });
    });

    it("still prefers the user's only online own device", () => {
      setupStores({ agencyConfig: {} });
      useDeviceStore.setState({
        deviceListMap: {
          [DEVICE_LIST_KEY]: [
            { deviceId: 'laptop', identitySource: 'machine-id', online: true, scope: 'personal' },
          ] as any,
        },
      });

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({
        boundDeviceId: 'laptop',
        executionTarget: 'device',
      });
    });

    it('keeps an explicit no-device pick and the desktop default', () => {
      setupStores({ agencyConfig: { executionTarget: 'none' } });
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({ executionTarget: 'none' });

      constState.isDesktop = true;
      setupStores({ agencyConfig: {} });
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({});
    });

    it('leaves the target unset without a device gateway or the Market trusted client', () => {
      setupStores({ agencyConfig: {} });

      constState.deviceGateway = false;
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({});

      constState.deviceGateway = true;
      constState.trustedClient = false;
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({});

      // Onlyboxes needs no Market authorization
      constState.sandbox = 'onlyboxes';
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({ executionTarget: 'sandbox' });
    });

    it('leaves the target unset without a sandbox or Gateway Mode', () => {
      constState.sandbox = 'unconfigured';
      setupStores({ agencyConfig: {} });
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({});

      constState.sandbox = 'market';
      constState.gatewayMode = false;
      expect(
        renderHook(() => useEffectiveAgencyConfig('agent-1')).result.current.agencyConfig,
      ).toEqual({});
    });
  });

  it('returns undefined config when agentId is missing', () => {
    setupStores({ override: { boundDeviceId: 'my-device' }, workspaceId: 'ws-1' });

    const { result } = renderHook(() => useEffectiveAgencyConfig(undefined));

    expect(result.current.agencyConfig).toBeUndefined();
    expect(result.current.canDisplayExecutionTarget).toBe(false);
    expect(result.current.canSelectExecutionTarget).toBe(false);
    expect(result.current.isPreferenceLoading).toBe(false);
    expect(result.current.workspaceScoped).toBe(false);
  });
});
