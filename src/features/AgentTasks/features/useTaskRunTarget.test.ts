import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTaskDeviceLockReason, useTaskRunTarget } from './useTaskRunTarget';

const DEVICE_AGENT_BOUND = 'device-agent-bound';
const DEVICE_TASK_PIN = 'device-task-pin';

const PERSONAL_DEVICE = { deviceId: 'device-personal', scope: 'personal' } as const;
const WORKSPACE_DEVICE = {
  deviceId: 'device-workspace',
  scope: 'workspace',
  visibility: 'public',
} as const;

const mocks = vi.hoisted(() => ({
  agency: {
    agencyConfig: {} as Record<string, unknown>,
    canSelectExecutionTarget: true,
    isPreferenceLoading: false,
    workspaceScoped: false,
  },
  /**
   * What the hook resolves when it applies the ACTIVE chat topic's machine
   * binding (no `topicId: null`), standing in for an open conversation bound
   * to a different device than the agent.
   */
  activeTopicAgency: undefined as undefined | { agencyConfig: Record<string, unknown> },
  agentState: { agentMap: {} as Record<string, { workspaceId?: string }> },
  devices: [] as { deviceId: string; scope?: string; visibility?: string }[],
  devicesConfirmed: true,
  devicesError: undefined as unknown,
  mutateDevices: vi.fn(),
  electron: { currentDeviceId: undefined as string | undefined, isDesktop: false },
}));

vi.mock('@lobechat/const', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    get isDesktop() {
      return mocks.electron.isDesktop;
    },
  };
});

vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (state: unknown) => unknown) =>
    selector({ gatewayDeviceInfo: { deviceId: mocks.electron.currentDeviceId } }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/store/device/useDeviceList', () => ({
  useDeviceList: () => ({
    data: mocks.devices,
    error: mocks.devicesError,
    isConfirmed: mocks.devicesConfirmed,
    isLoading: false,
    isValidating: false,
    mutate: mocks.mutateDevices,
  }),
}));

vi.mock('@/hooks/useEffectiveAgencyConfig', () => ({
  useEffectiveAgencyConfig: (_agentId?: string, options: { topicId?: string | null } = {}) =>
    options.topicId === null || !mocks.activeTopicAgency
      ? mocks.agency
      : { ...mocks.agency, ...mocks.activeTopicAgency },
}));

vi.mock('@/helpers/gatewayMode', () => ({
  useIsGatewayModeEnabled: () => false,
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: unknown) => unknown) =>
    selector({ agentMap: mocks.agentState.agentMap, localAgentWorkingDirectoryMap: {} }),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgencyConfigById: () => () => undefined,
    isAgentHeterogeneousById: () => () => true,
  },
}));

const deviceBoundAgent = {
  boundDeviceId: DEVICE_AGENT_BOUND,
  executionTarget: 'device',
  heterogeneousProvider: { type: 'claude-code' },
};

beforeEach(() => {
  mocks.activeTopicAgency = undefined;
  mocks.devicesConfirmed = true;
  mocks.devicesError = undefined;
  mocks.mutateDevices.mockReset();
  mocks.agency.agencyConfig = {};
  mocks.agency.canSelectExecutionTarget = true;
  mocks.agency.isPreferenceLoading = false;
  mocks.agentState.agentMap = {};
  mocks.devices = [];
  mocks.electron = { currentDeviceId: undefined, isDesktop: false };
});

const AS_CREATOR = { canPinPrivateDevices: true };

describe('useTaskRunTarget', () => {
  // A task's runs never carry the open chat topic's binding, so the machine
  // shown for a task must not follow whatever conversation happens to be active.
  it('keeps the target controls pending while the device list is the stored copy', () => {
    mocks.devices = [PERSONAL_DEVICE];
    mocks.devicesConfirmed = false;

    const { result, rerender } = renderHook(() =>
      useTaskRunTarget('agent-1', undefined, AS_CREATOR),
    );

    // A stored row may since have been deleted or unshared: no pin from it yet.
    expect(result.current.isPending).toBe(true);

    mocks.devicesConfirmed = true;
    rerender();

    expect(result.current.isPending).toBe(false);
  });

  it('unlocks with a retry, not a pin, when the unconfirmed device list fails to load', () => {
    mocks.devices = [PERSONAL_DEVICE];
    mocks.devicesConfirmed = false;
    mocks.devicesError = new Error('network down');

    const { result } = renderHook(() => useTaskRunTarget('agent-1', undefined, AS_CREATOR));

    // Not stuck pending: the chip opens and says why, offering a retry.
    expect(result.current.isPending).toBe(false);
    expect(result.current.devicesFailed).toBe(true);

    result.current.retryDevices();
    expect(mocks.mutateDevices).toHaveBeenCalledTimes(1);
  });

  it('ignores the active chat topic device binding', () => {
    mocks.agency.agencyConfig = deviceBoundAgent;
    mocks.activeTopicAgency = {
      agencyConfig: { ...deviceBoundAgent, boundDeviceId: 'device-chat-topic' },
    };

    const { result } = renderHook(() => useTaskRunTarget('agent-1', undefined, AS_CREATOR));

    expect(result.current.deviceId).toBe(DEVICE_AGENT_BOUND);
  });

  it('offers the directory control when the machine comes from the AGENT, not the task', () => {
    // The machine the run lands on may be the assignee's own bound device. This
    // used to report `none`, so the task showed a non-interactive hint and had
    // no way to pick a directory even though the runner supports one.
    mocks.agency.agencyConfig = deviceBoundAgent;

    const { result } = renderHook(() => useTaskRunTarget('agent-1', undefined, AS_CREATOR));

    expect(result.current.deviceId).toBe(DEVICE_AGENT_BOUND);
    expect(result.current.directoryKind).toBe('device');
    expect(result.current.pinnedDeviceId).toBeUndefined();
  });

  it('offers the directory control for a local target on this desktop', () => {
    // A `local` run still starts in a path on a machine — this desktop. This
    // used to report `none`, leaving the task with a dead "Follow agent" hint.
    mocks.electron = { currentDeviceId: 'device-this-desktop', isDesktop: true };
    mocks.agency.agencyConfig = {
      executionTarget: 'local',
      heterogeneousProvider: { type: 'claude-code' },
    };

    const { result } = renderHook(() => useTaskRunTarget('agent-1', undefined, AS_CREATOR));

    expect(result.current.inheritedTarget).toBe('local');
    expect(result.current.deviceId).toBe('device-this-desktop');
    expect(result.current.directoryKind).toBe('device');
    expect(result.current.pinnedDeviceId).toBeUndefined();
  });

  it('prefers the bound device for a local target, the machine the server routes to', () => {
    mocks.electron = { currentDeviceId: 'device-this-desktop', isDesktop: true };
    mocks.agency.agencyConfig = {
      boundDeviceId: DEVICE_AGENT_BOUND,
      executionTarget: 'local',
      heterogeneousProvider: { type: 'claude-code' },
    };

    const { result } = renderHook(() => useTaskRunTarget('agent-1', undefined, AS_CREATOR));

    expect(result.current.deviceId).toBe(DEVICE_AGENT_BOUND);
    expect(result.current.directoryKind).toBe('device');
  });

  it('offers no directory control for a workspace agent whose local machine is outside the task pool', () => {
    // A member's personal desktop cannot be resolved by the task's automation or
    // collaborators, so pinning it through a directory pick would strand the task.
    mocks.electron = { currentDeviceId: PERSONAL_DEVICE.deviceId, isDesktop: true };
    mocks.agentState.agentMap = { 'agent-1': { workspaceId: 'ws-1' } };
    mocks.devices = [PERSONAL_DEVICE, WORKSPACE_DEVICE];
    mocks.agency.agencyConfig = {
      executionTarget: 'local',
      heterogeneousProvider: { type: 'claude-code' },
    };

    const { result } = renderHook(() => useTaskRunTarget('agent-1', undefined, AS_CREATOR));

    expect(result.current.deviceId).toBeUndefined();
    expect(result.current.directoryKind).not.toBe('device');
  });

  it('ignores a task pin the run side would drop for a fixed selection policy', () => {
    // `resolveExecutionPlan` clears `requestedDeviceId` when the policy is
    // fixed, so showing that pin would name a machine the run never reaches —
    // and would offer that machine's paths, which still reach the topic.
    mocks.agency.agencyConfig = {
      executionTarget: 'sandbox',
      heterogeneousProvider: { type: 'claude-code' },
    };
    mocks.agency.canSelectExecutionTarget = false;

    const { result } = renderHook(() => useTaskRunTarget('agent-1', DEVICE_TASK_PIN, AS_CREATOR));

    expect(result.current.pinnedDeviceId).toBeUndefined();
    expect(result.current.isDeviceTarget).toBe(false);
    expect(result.current.deviceId).not.toBe(DEVICE_TASK_PIN);
    expect(result.current.directoryKind).not.toBe('device');
  });

  it('falls back to the agent device when a pin is dropped by a fixed policy', () => {
    mocks.agency.agencyConfig = deviceBoundAgent;
    mocks.agency.canSelectExecutionTarget = false;

    const { result } = renderHook(() => useTaskRunTarget('agent-1', DEVICE_TASK_PIN, AS_CREATOR));

    expect(result.current.pinnedDeviceId).toBeUndefined();
    expect(result.current.deviceId).toBe(DEVICE_AGENT_BOUND);
  });

  it('honours a task pin when the policy allows selection', () => {
    mocks.agency.agencyConfig = {
      executionTarget: 'sandbox',
      heterogeneousProvider: { type: 'claude-code' },
    };

    const { result } = renderHook(() => useTaskRunTarget('agent-1', DEVICE_TASK_PIN, AS_CREATOR));

    expect(result.current.pinnedDeviceId).toBe(DEVICE_TASK_PIN);
    expect(result.current.isDeviceTarget).toBe(true);
    expect(result.current.effectiveTarget).toBe('device');
    expect(result.current.deviceId).toBe(DEVICE_TASK_PIN);
    expect(result.current.directoryKind).toBe('device');
  });

  it('offers a workspace agent only the workspace pool', () => {
    // A deviceId carries the identity it was enrolled under, so a personal
    // machine is not resolvable by a workspace agent's run — and a Task's
    // scheduled runs use the workspace principal, not the member looking at it.
    // The pin itself still stands (the run routes to it), which is why the chip
    // has to render it as a device rather than silently falling back.
    mocks.agentState.agentMap = { 'agent-1': { workspaceId: 'ws-1' } };
    mocks.devices = [PERSONAL_DEVICE, WORKSPACE_DEVICE];

    const { result } = renderHook(() =>
      useTaskRunTarget('agent-1', PERSONAL_DEVICE.deviceId, AS_CREATOR),
    );

    expect(result.current.devices?.map((device) => device.deviceId)).toEqual([
      WORKSPACE_DEVICE.deviceId,
    ]);
    expect(result.current.pinnedDeviceId).toBe(PERSONAL_DEVICE.deviceId);
  });

  it('offers a collaborator on someone else’s task only public workspace devices', () => {
    // Scheduled runs execute as the task's creator, who cannot resolve a
    // collaborator's private workspace device.
    mocks.agentState.agentMap = { 'agent-1': { workspaceId: 'ws-1' } };
    mocks.devices = [
      { deviceId: 'device-private', scope: 'workspace', visibility: 'private' },
      WORKSPACE_DEVICE,
    ];

    const { result } = renderHook(() =>
      useTaskRunTarget('agent-1', undefined, { canPinPrivateDevices: false }),
    );

    expect(result.current.devices?.map((device) => device.deviceId)).toEqual([
      WORKSPACE_DEVICE.deviceId,
    ]);
  });

  it('offers the task creator their own private devices with the public pool', () => {
    // A device list only carries the caller's own private rows, and a Task's
    // runs execute as its creator, who resolves the machine they enrolled.
    mocks.agentState.agentMap = { 'agent-1': { workspaceId: 'ws-1' } };
    mocks.devices = [
      { deviceId: 'device-private', scope: 'workspace', visibility: 'private' },
      WORKSPACE_DEVICE,
    ];

    const { result } = renderHook(() => useTaskRunTarget('agent-1', undefined, AS_CREATOR));

    expect(result.current.devices?.map((device) => device.deviceId)).toEqual([
      'device-private',
      WORKSPACE_DEVICE.deviceId,
    ]);
  });

  it('offers an agent outside a workspace only its own machines', () => {
    mocks.devices = [PERSONAL_DEVICE, WORKSPACE_DEVICE];

    const { result } = renderHook(() => useTaskRunTarget('agent-1', undefined, AS_CREATOR));

    expect(result.current.devices?.map((device) => device.deviceId)).toEqual([
      PERSONAL_DEVICE.deviceId,
    ]);
  });
});

describe('getTaskDeviceLockReason', () => {
  it('explains a lock caused by the unconfirmed device list as pending, not fixed', () => {
    expect(getTaskDeviceLockReason({ canSelect: true, isPending: true })).toBe('pending');
  });

  it('keeps the fixed reason for an author-fixed policy or a disabled form', () => {
    expect(getTaskDeviceLockReason({ canSelect: false, isPending: true })).toBe('fixed');
    expect(getTaskDeviceLockReason({ canSelect: true, disabled: true, isPending: false })).toBe(
      'fixed',
    );
  });

  it('does not lock a selectable, confirmed target', () => {
    expect(getTaskDeviceLockReason({ canSelect: true, isPending: false })).toBeUndefined();
  });
});
