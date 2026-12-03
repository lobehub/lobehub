import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { useDeviceStore } from '@/store/device';
import { DEVICE_LIST_KEY } from '@/store/device/projection';
import { useUserStore } from '@/store/user';

import { useEffectiveAgencyConfig } from './useEffectiveAgencyConfig';

const constState = vi.hoisted(() => ({ gatewayMode: true, isDesktop: false }));
vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get isDesktop() {
    return constState.isDesktop;
  },
}));
vi.mock('@/helpers/gatewayMode', () => ({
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
          projectSandboxFallback?: boolean;
          workingDirectory?: string;
        };
        projectId?: string;
        projectWorkingDirectoryId?: string;
      }
    | undefined,
}));
const chatSelectors = vi.hoisted(() => [] as ((s: { activeTopicId: string }) => unknown)[]);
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

const initialDeviceListReplica = useDeviceStore.getState().deviceListReplica;
/** The device list as the server confirmed it this session. */
const confirmDeviceList = (deviceIds: string[]) =>
  useDeviceStore.setState({
    deviceListMap: {
      [DEVICE_LIST_KEY]: deviceIds.map((deviceId) => ({ deviceId, online: false })) as any,
    },
    deviceListReplica: {
      ...initialDeviceListReplica,
      entries: { [DEVICE_LIST_KEY]: { source: 'server' } },
    } as any,
  });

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
    useDeviceStore.setState({ deviceListMap: {}, deviceListReplica: initialDeviceListReplica });
  });

  it('returns the shared config as-is for personal agents, ignoring any override', () => {
    setupStores({ override: { boundDeviceId: 'my-device', executionTarget: 'device' } });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.agencyConfig).toEqual(sharedConfig);
    expect(result.current.workspaceScoped).toBe(false);
  });

  it('merges the caller override over the shared config for workspace agents', () => {
    setupStores({
      override: { boundDeviceId: 'my-device', executionTarget: 'local' },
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
      deviceBindingRemoved: false,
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

  it("applies the author's or Workspace admin's own override on a public Workspace Agent", () => {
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
      agencyConfig: { boundDeviceId: 'manager-desktop', executionTarget: 'local' },
      canDisplayExecutionTarget: true,
      canSelectExecutionTarget: true,
      deviceBindingRemoved: false,
      executionTargetOverridden: true,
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

  it('reports that a member override applies instead of the shared default', () => {
    setupStores({
      override: { boundDeviceId: 'my-device', executionTarget: 'device' },
      visibility: 'public',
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

  it('preserves workspace scope when an override has no explicit execution target', () => {
    setupStores({ override: { boundDeviceId: 'my-device' }, workspaceId: 'ws-1' });

    const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

    expect(result.current.agencyConfig?.boundDeviceId).toBe('my-device');
    expect(result.current.workspaceScoped).toBe(true);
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

  describe('a picked device that was removed', () => {
    it('shows the platform default instead of a device nothing can run on', () => {
      setupStores();
      confirmDeviceList(['another-device']);

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({});
      expect(result.current.deviceBindingRemoved).toBe(true);
    });

    it("takes the user's only own online device on web", () => {
      setupStores();
      useDeviceStore.setState({
        deviceListMap: {
          [DEVICE_LIST_KEY]: [{ deviceId: 'laptop', online: true, scope: 'personal' }] as any,
        },
        deviceListReplica: {
          ...initialDeviceListReplica,
          entries: { [DEVICE_LIST_KEY]: { source: 'server' } },
        } as any,
      });

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({
        boundDeviceId: 'laptop',
        executionTarget: 'device',
      });
      expect(result.current.deviceBindingRemoved).toBe(true);
    });

    it('keeps the pick while the device exists or the list is unconfirmed', () => {
      setupStores();
      // a persisted copy may simply miss the row
      useDeviceStore.setState({
        deviceListMap: { [DEVICE_LIST_KEY]: [{ deviceId: 'another-device' }] as any },
      });
      const unconfirmed = renderHook(() => useEffectiveAgencyConfig('agent-1'));
      expect(unconfirmed.result.current.agencyConfig).toEqual(sharedConfig);
      expect(unconfirmed.result.current.deviceBindingRemoved).toBe(false);

      confirmDeviceList(['creator-device']);
      const existing = renderHook(() => useEffectiveAgencyConfig('agent-1'));
      expect(existing.result.current.agencyConfig).toEqual(sharedConfig);
      expect(existing.result.current.deviceBindingRemoved).toBe(false);
    });

    it("returns a member to the shared target when the member's own pick is gone", () => {
      setupStores({
        override: { boundDeviceId: 'my-device', executionTarget: 'device' },
        visibility: 'public',
        workspaceId: 'ws-1',
      });
      confirmDeviceList(['creator-device']);

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual(sharedConfig);
      expect(result.current.deviceBindingRemoved).toBe(true);
      expect(result.current.executionTargetOverridden).toBe(false);
      expect(result.current.workspaceScoped).toBe(true);
    });

    it('does not report the fallback for a conversation pinned to its own machine', () => {
      setupStores();
      confirmDeviceList(['topic-device']);
      topicState.topic = { agentId: 'agent-1', metadata: { boundDeviceId: 'topic-device' } };

      const { result } = renderHook(() => useEffectiveAgencyConfig('agent-1'));

      expect(result.current.agencyConfig).toEqual({
        boundDeviceId: 'topic-device',
        executionTarget: 'device',
      });
      expect(result.current.deviceBindingRemoved).toBe(false);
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
