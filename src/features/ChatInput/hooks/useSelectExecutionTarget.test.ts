import { toast } from '@lobehub/ui';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  useClearExecutionTargetOverride,
  useSelectExecutionTarget,
} from './useSelectExecutionTarget';

const testState = vi.hoisted(() => ({
  access: {
    canManageAgent: true,
    isAccessLoading: false,
  },
  agent: {
    agencyConfig: undefined as
      | {
          boundDeviceId?: string;
          executionTargetSelectionPolicy?: 'fixed' | 'member';
          executionTarget?: string;
          heterogeneousProvider?: { type: string };
          localSandbox?: boolean;
        }
      | undefined,
    agentMap: {} as Record<
      string,
      { visibility?: 'private' | 'public'; workspaceId?: string | null }
    >,
    isHetero: false,
    updateAgentConfigById: vi.fn(),
  },
  electron: {
    gatewayDeviceInfo: undefined as { deviceId?: string } | undefined,
  },
  getDeviceInfo: vi.fn(),
  isDesktop: false,
  devices: [] as { deviceId: string; visibility?: 'private' | 'public' }[],
  localMachineDeviceIds: [] as string[],
  user: {
    updateWorkspaceUserPreference: vi.fn(),
    workspaceUserPreference: {} as {
      agentDeviceOverrides?: Record<
        string,
        {
          boundDeviceId?: string;
          executionTarget?: string;
          localSandbox?: boolean;
          scope?: 'self';
        }
      >;
    },
  },
}));

vi.mock('@lobechat/const', () => ({
  get isDesktop() {
    return testState.isDesktop;
  },
}));

vi.mock('@lobehub/ui', () => ({
  toast: { error: vi.fn() },
}));

vi.mock('i18next', () => ({
  t: (key: string) => key,
}));

vi.mock('@/services/electron/gatewayConnection', () => ({
  gatewayConnectionService: {
    getDeviceInfo: () => testState.getDeviceInfo(),
  },
}));

vi.mock('@/store/device', () => ({
  deviceSelectors: {
    getDeviceById: (deviceId?: string) => () =>
      testState.devices.find((device) => device.deviceId === deviceId),
  },
  getDeviceStoreState: () => ({}),
}));

vi.mock('@/hooks/useLocalMachineDeviceIds', () => ({
  useLocalMachineDeviceIds: () => testState.localMachineDeviceIds,
}));

vi.mock('@/features/ResourcePermission/useAgentManagementAccess', () => ({
  useAgentManagementAccess: () => testState.access,
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: typeof testState.agent) => unknown) => selector(testState.agent),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgencyConfigById: () => (s: typeof testState.agent) => s.agencyConfig,
    isAgentHeterogeneousById: () => (s: typeof testState.agent) => s.isHetero,
  },
}));

vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (s: typeof testState.electron) => unknown) =>
    selector(testState.electron),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (s: typeof testState.user) => unknown) => selector(testState.user),
}));

describe('useSelectExecutionTarget', () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
    testState.access.canManageAgent = true;
    testState.access.isAccessLoading = false;
    testState.agent.agencyConfig = undefined;
    testState.agent.agentMap = {};
    testState.agent.isHetero = false;
    testState.agent.updateAgentConfigById = vi.fn();
    testState.electron.gatewayDeviceInfo = undefined;
    testState.getDeviceInfo = vi.fn();
    testState.isDesktop = false;
    testState.devices = [];
    testState.localMachineDeviceIds = [];
    testState.user.workspaceUserPreference = {};
    testState.user.updateWorkspaceUserPreference = vi.fn();
  });

  describe('personal agent — writes to the shared agencyConfig', () => {
    it('persists the target as-is when switching to sandbox, keeping any existing boundDeviceId', async () => {
      testState.agent.agencyConfig = { boundDeviceId: 'device-1', executionTarget: 'local' };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('sandbox');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: { boundDeviceId: 'device-1', executionTarget: 'sandbox' },
        },
        { rethrow: true },
      );
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });

    it('pins the given deviceId when switching to a specific device', async () => {
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await expect(result.current('device', 'device-2')).resolves.toBe(true);

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: { boundDeviceId: 'device-2', executionTarget: 'device' },
        },
        { rethrow: true },
      );
    });

    it("stores 'local' verbatim (not pre-resolved to 'device') to preserve the in-process IPC path", async () => {
      testState.isDesktop = true;
      testState.electron.gatewayDeviceInfo = { deviceId: 'this-machine' };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('local');

      expect(testState.getDeviceInfo).not.toHaveBeenCalled();
      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: { boundDeviceId: 'this-machine', executionTarget: 'local' },
        },
        { rethrow: true },
      );
    });

    it('falls back to the gateway connection service when no gateway deviceId is cached yet', async () => {
      testState.isDesktop = true;
      testState.getDeviceInfo.mockResolvedValue({ deviceId: 'resolved-device' });
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('local');

      expect(testState.getDeviceInfo).toHaveBeenCalled();
      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: { boundDeviceId: 'resolved-device', executionTarget: 'local' },
        },
        { rethrow: true },
      );
    });

    it('keeps the previous boundDeviceId when the local device cannot be resolved for a non-hetero agent', async () => {
      testState.agent.agencyConfig = { boundDeviceId: 'stale-device', executionTarget: 'sandbox' };
      testState.getDeviceInfo.mockRejectedValue(new Error('no gateway'));
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('local');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: { boundDeviceId: 'stale-device', executionTarget: 'local' },
        },
        { rethrow: true },
      );
    });

    // automatic corrections must not trigger phantom save-error toasts: the device switcher defaults an unset target to `local` on
    // mount. In a workspace that write can be rejected (edit lock / resource
    // access), and the generic failure toast then claims the user's change was
    // not applied — on an agent they only opened, having changed nothing.
    it('suppresses the failure toast when the target is being defaulted automatically', async () => {
      testState.isDesktop = true;
      testState.electron.gatewayDeviceInfo = { deviceId: 'this-machine' };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('local', undefined, { silent: true });

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        { agencyConfig: { boundDeviceId: 'this-machine', executionTarget: 'local' } },
        { rethrow: true, showErrorMessage: false },
      );
    });

    it('records the sandbox choice alongside a local pick', async () => {
      testState.isDesktop = true;
      testState.electron.gatewayDeviceInfo = { deviceId: 'this-machine' };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('local', undefined, { localSandbox: true });

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: {
            boundDeviceId: 'this-machine',
            executionTarget: 'local',
            localSandbox: true,
          },
        },
        { rethrow: true },
      );
    });

    it('clears the sandbox when the plain local row is picked', async () => {
      // Switching back has to be an explicit `false`, not an omission — a
      // leftover `true` would keep fencing a run the user just un-fenced.
      testState.isDesktop = true;
      testState.electron.gatewayDeviceInfo = { deviceId: 'this-machine' };
      testState.agent.agencyConfig = { executionTarget: 'local', localSandbox: true };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('local', undefined, { localSandbox: false });

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: {
            boundDeviceId: 'this-machine',
            executionTarget: 'local',
            localSandbox: false,
          },
        },
        { rethrow: true },
      );
    });

    it('leaves the stored sandbox choice dormant when switching to another environment', async () => {
      // Cloud Sandbox has no opinion about how the user's own machine is
      // fenced, so flipping away and back must not silently forget it.
      testState.agent.agencyConfig = { executionTarget: 'local', localSandbox: true };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('sandbox');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: { executionTarget: 'sandbox', localSandbox: true },
        },
        { rethrow: true },
      );
    });

    it('does not switch a heterogeneous agent to local when no device can be resolved', async () => {
      testState.agent.isHetero = true;
      testState.getDeviceInfo.mockRejectedValue(new Error('no gateway'));
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('local');

      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });
  });

  describe('public Workspace agent — a shared default, and an own pick on request', () => {
    const SHARED = { rethrow: true, sharedExecutionTarget: true };

    beforeEach(() => {
      testState.access.canManageAgent = false;
      testState.agent.agentMap = { 'agent-id': { visibility: 'public', workspaceId: 'ws-1' } };
    });

    it("writes a member's device pick to the shared config, never a personal override", async () => {
      testState.devices = [{ deviceId: 'ws-device', visibility: 'public' }];
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await expect(result.current('device', 'ws-device')).resolves.toBe(true);

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        { agencyConfig: { boundDeviceId: 'ws-device', executionTarget: 'device' } },
        SHARED,
      );
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });

    it('ignores a stale personal override when writing the shared target', async () => {
      testState.user.workspaceUserPreference = {
        agentDeviceOverrides: {
          'agent-id': { boundDeviceId: 'japan-node', executionTarget: 'device' },
        },
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('sandbox');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        { agencyConfig: { executionTarget: 'sandbox' } },
        SHARED,
      );
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });

    it("makes a pick of this computer the caller's own Only-me pick", async () => {
      testState.isDesktop = true;
      testState.electron.gatewayDeviceInfo = { deviceId: 'this-machine' };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await expect(result.current('local')).resolves.toBe(true);

      expect(testState.user.updateWorkspaceUserPreference).toHaveBeenCalledWith({
        agentDeviceOverrides: {
          'agent-id': { boundDeviceId: 'this-machine', executionTarget: 'local', scope: 'self' },
        },
      });
      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it('keeps a caller who chose Only me on their own pick', async () => {
      testState.devices = [{ deviceId: 'ws-device', visibility: 'public' }];
      testState.user.workspaceUserPreference = {
        agentDeviceOverrides: { 'agent-id': { executionTarget: 'sandbox', scope: 'self' } },
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await expect(result.current('device', 'ws-device')).resolves.toBe(true);

      expect(testState.user.updateWorkspaceUserPreference).toHaveBeenCalledWith({
        agentDeviceOverrides: {
          'agent-id': { boundDeviceId: 'ws-device', executionTarget: 'device', scope: 'self' },
        },
      });
      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it('refuses a private device on the workspace default, also for a manager', async () => {
      testState.access.canManageAgent = true;
      testState.devices = [{ deviceId: 'my-cloud-machine', visibility: 'private' }];
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await expect(result.current('device', 'my-cloud-machine')).resolves.toBe(false);

      expect(toast.error).toHaveBeenCalledWith(
        'heteroAgent.executionTarget.sharedLocalUnavailable',
      );
      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });

    it('stays silent when an automatic default is refused', async () => {
      testState.devices = [{ deviceId: 'my-cloud-machine', visibility: 'private' }];
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('device', 'my-cloud-machine', { silent: true });

      expect(toast.error).not.toHaveBeenCalled();
    });

    it('says why an Only-me pick is refused while the target is fixed', async () => {
      testState.access.canManageAgent = true;
      testState.isDesktop = true;
      testState.electron.gatewayDeviceInfo = { deviceId: 'this-machine' };
      testState.agent.agencyConfig = {
        executionTarget: 'sandbox',
        executionTargetSelectionPolicy: 'fixed',
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await expect(result.current('local')).resolves.toBe(false);

      expect(toast.error).toHaveBeenCalledWith('heteroAgent.executionTarget.scope.fixedNote');
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });

    it('moves the default for a manager whose own pick is paused by a fixed policy', async () => {
      testState.access.canManageAgent = true;
      testState.agent.agencyConfig = {
        executionTarget: 'sandbox',
        executionTargetSelectionPolicy: 'fixed',
      };
      testState.devices = [{ deviceId: 'ws-device', visibility: 'public' }];
      testState.user.workspaceUserPreference = {
        agentDeviceOverrides: { 'agent-id': { executionTarget: 'sandbox', scope: 'self' } },
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await expect(result.current('device', 'ws-device')).resolves.toBe(true);

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: {
            boundDeviceId: 'ws-device',
            executionTarget: 'device',
            executionTargetSelectionPolicy: 'fixed',
          },
        },
        SHARED,
      );
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });

    it('refuses an Only-me pick while the target is fixed, also for a manager', async () => {
      testState.access.canManageAgent = true;
      testState.agent.agencyConfig = {
        executionTarget: 'sandbox',
        executionTargetSelectionPolicy: 'fixed',
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id', { scope: 'self' }));

      await expect(result.current('sandbox')).resolves.toBe(false);

      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it("keeps a manager's pick of this machine's public workspace row a shared binding", async () => {
      testState.access.canManageAgent = true;
      testState.isDesktop = true;
      testState.localMachineDeviceIds = ['this-machine', 'this-machine-ws'];
      testState.devices = [{ deviceId: 'this-machine-ws', visibility: 'public' }];
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('device', 'this-machine-ws');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        { agencyConfig: { boundDeviceId: 'this-machine-ws', executionTarget: 'device' } },
        SHARED,
      );
    });

    it('does not let a member move the target while it is fixed', async () => {
      testState.agent.agencyConfig = {
        boundDeviceId: 'shared-device',
        executionTarget: 'device',
        executionTargetSelectionPolicy: 'fixed',
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await expect(result.current('sandbox')).resolves.toBe(false);

      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it('lets the author or Workspace admin move the target while it is fixed', async () => {
      testState.access.canManageAgent = true;
      testState.agent.agencyConfig = {
        boundDeviceId: 'shared-device',
        executionTarget: 'device',
        executionTargetSelectionPolicy: 'fixed',
      };
      const { result } = renderHook(() =>
        useSelectExecutionTarget('agent-id', { scope: 'workspace' }),
      );

      await result.current('sandbox');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: {
            boundDeviceId: 'shared-device',
            executionTarget: 'sandbox',
            executionTargetSelectionPolicy: 'fixed',
          },
        },
        SHARED,
      );
    });

    it('reports a failed shared save as not applied', async () => {
      testState.agent.updateAgentConfigById = vi.fn().mockRejectedValue(new Error('denied'));
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await expect(result.current('sandbox')).resolves.toBe(false);
    });
  });

  describe("private Workspace agent — the owner's `local` pick stays per-user", () => {
    // A `local` pick binds the owner's PERSONAL desktop device, which the
    // shared row must never reference — the server rejects it with
    // `WorkspaceAgentRequiresWorkspaceDevice`. So it lands in the per-user
    // override (only a private agent still reads it).
    it("routes the owner's pick of this machine's private workspace row into the per-user override", async () => {
      testState.access.canManageAgent = true;
      testState.agent.agentMap = {
        'agent-id': { visibility: 'private', workspaceId: 'ws-1' },
      };
      testState.isDesktop = true;
      testState.localMachineDeviceIds = ['this-machine', 'this-machine-ws'];
      testState.devices = [{ deviceId: 'this-machine-ws', visibility: 'private' }];
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('device', 'this-machine-ws', { silent: true });

      expect(testState.user.updateWorkspaceUserPreference).toHaveBeenCalledWith({
        agentDeviceOverrides: {
          'agent-id': {
            boundDeviceId: 'this-machine-ws',
            executionTarget: 'device',
            scope: 'self',
          },
        },
      });
      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it("routes a private Workspace agent owner's 'local' pick into the per-user override", async () => {
      testState.agent.agentMap = {
        'agent-id': { visibility: 'private', workspaceId: 'ws-1' },
      };
      testState.isDesktop = true;
      testState.electron.gatewayDeviceInfo = { deviceId: 'this-machine' };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('local');

      expect(testState.user.updateWorkspaceUserPreference).toHaveBeenCalledWith({
        agentDeviceOverrides: {
          'agent-id': { boundDeviceId: 'this-machine', executionTarget: 'local', scope: 'self' },
        },
      });
      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it("clears the owner's own routing override when they pick a shared target", async () => {
      // Without this, the earlier `local` override would keep shadowing the
      // shared target the manager just wrote. The sandbox fence stays dormant —
      // it qualifies their machine, not this pick.
      testState.access.canManageAgent = true;
      testState.agent.agentMap = {
        'agent-id': { visibility: 'private', workspaceId: 'ws-1' },
      };
      testState.user.workspaceUserPreference = {
        agentDeviceOverrides: {
          'agent-id': {
            boundDeviceId: 'this-machine',
            executionTarget: 'local',
            localSandbox: true,
          },
        },
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('sandbox');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: { executionTarget: 'sandbox' },
        },
        { rethrow: true },
      );
      expect(testState.user.updateWorkspaceUserPreference).toHaveBeenCalledWith({
        agentDeviceOverrides: {
          'agent-id': { localSandbox: true },
        },
      });
    });

    it('keeps the routing override intact when the shared save fails', async () => {
      // The store rolls the optimistic config back and toasts on failure; the
      // caller's previously valid `local` pick must survive it — clearing the
      // override for a save that never happened would silently reroute them to
      // the old shared target.
      testState.access.canManageAgent = true;
      testState.agent.agentMap = {
        'agent-id': { visibility: 'private', workspaceId: 'ws-1' },
      };
      testState.agent.updateAgentConfigById = vi.fn().mockRejectedValue(new Error('save failed'));
      testState.user.workspaceUserPreference = {
        agentDeviceOverrides: {
          'agent-id': { boundDeviceId: 'this-machine', executionTarget: 'local' },
        },
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('sandbox');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledTimes(1);
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });

    it('restores the shared config when clearing the override fails after a successful save', async () => {
      // The shared save persisted but the override clear rolled back — the old
      // `local` override would shadow the new shared target (split state), so
      // the hook compensates by writing the previous shared config back.
      testState.access.canManageAgent = true;
      testState.agent.agentMap = {
        'agent-id': { visibility: 'private', workspaceId: 'ws-1' },
      };
      testState.agent.agencyConfig = { executionTarget: 'device', boundDeviceId: 'ws-device' };
      testState.user.updateWorkspaceUserPreference = vi
        .fn()
        .mockRejectedValue(new Error('clear failed'));
      testState.user.workspaceUserPreference = {
        agentDeviceOverrides: {
          'agent-id': { boundDeviceId: 'this-machine', executionTarget: 'local' },
        },
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('sandbox');

      expect(testState.agent.updateAgentConfigById).toHaveBeenNthCalledWith(
        1,
        'agent-id',
        {
          agencyConfig: {
            boundDeviceId: 'ws-device',
            executionTarget: 'sandbox',
          },
        },
        { rethrow: true },
      );
      expect(testState.agent.updateAgentConfigById).toHaveBeenNthCalledWith(
        2,
        'agent-id',
        {
          agencyConfig: { boundDeviceId: 'ws-device', executionTarget: 'device' },
        },
        { showErrorMessage: false },
      );
    });

    it('leaves the preference untouched when the owner picks a shared target with no override', async () => {
      testState.access.canManageAgent = true;
      testState.agent.agentMap = {
        'agent-id': { visibility: 'private', workspaceId: 'ws-1' },
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('sandbox');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: { executionTarget: 'sandbox' },
        },
        { rethrow: true },
      );
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });
  });

  describe('private Workspace agent — writes to the owner-controlled shared config', () => {
    it('switches target directly even when the future public policy is fixed', async () => {
      testState.agent.agentMap = {
        'agent-id': { visibility: 'private', workspaceId: 'ws-1' },
      };
      testState.agent.agencyConfig = {
        boundDeviceId: 'owner-device',
        executionTarget: 'device',
        executionTargetSelectionPolicy: 'fixed',
      };
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id'));

      await result.current('sandbox');

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        {
          agencyConfig: {
            boundDeviceId: 'owner-device',
            executionTarget: 'sandbox',
            executionTargetSelectionPolicy: 'fixed',
          },
        },
        { rethrow: true },
      );
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });
  });

  describe('explicit scope — the caller names whose environment changes', () => {
    beforeEach(() => {
      testState.agent.agentMap = {
        'agent-id': { visibility: 'public', workspaceId: 'ws-1' },
      };
    });

    it("writes a manager's 'self' pick into their own override, leaving the default alone", async () => {
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id', { scope: 'self' }));

      await expect(result.current('sandbox')).resolves.toBe(true);

      expect(testState.user.updateWorkspaceUserPreference).toHaveBeenCalledWith({
        agentDeviceOverrides: { 'agent-id': { executionTarget: 'sandbox', scope: 'self' } },
      });
      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it('lets a member put their own private cloud machine on their Only-me pick', async () => {
      testState.access.canManageAgent = false;
      testState.devices = [{ deviceId: 'my-cloud-machine', visibility: 'private' }];
      const { result } = renderHook(() => useSelectExecutionTarget('agent-id', { scope: 'self' }));

      await expect(result.current('device', 'my-cloud-machine')).resolves.toBe(true);

      expect(testState.user.updateWorkspaceUserPreference).toHaveBeenCalledWith({
        agentDeviceOverrides: {
          'agent-id': {
            boundDeviceId: 'my-cloud-machine',
            executionTarget: 'device',
            scope: 'self',
          },
        },
      });
    });

    it("keeps a manager's own choice when they change the workspace default", async () => {
      testState.user.workspaceUserPreference = {
        agentDeviceOverrides: {
          'agent-id': { boundDeviceId: 'my-mac', executionTarget: 'device', scope: 'self' },
        },
      };
      const { result } = renderHook(() =>
        useSelectExecutionTarget('agent-id', { scope: 'workspace' }),
      );

      await expect(result.current('sandbox')).resolves.toBe(true);

      expect(testState.agent.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-id',
        { agencyConfig: { executionTarget: 'sandbox' } },
        { rethrow: true, sharedExecutionTarget: true },
      );
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });

    it('refuses to put this computer on the workspace default', async () => {
      testState.electron.gatewayDeviceInfo = { deviceId: 'this-machine' };
      testState.isDesktop = true;
      const { result } = renderHook(() =>
        useSelectExecutionTarget('agent-id', { scope: 'workspace' }),
      );

      await expect(result.current('local')).resolves.toBe(false);

      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });

    it('refuses a workspace default change from a member while the target is fixed', async () => {
      testState.access.canManageAgent = false;
      testState.agent.agencyConfig = {
        executionTarget: 'sandbox',
        executionTargetSelectionPolicy: 'fixed',
      };
      const { result } = renderHook(() =>
        useSelectExecutionTarget('agent-id', { scope: 'workspace' }),
      );

      await expect(result.current('sandbox')).resolves.toBe(false);

      expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
      expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
    });
  });
});

describe('useClearExecutionTargetOverride', () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
    testState.agent.agentMap = { 'agent-id': { visibility: 'public', workspaceId: 'ws-1' } };
    testState.user.updateWorkspaceUserPreference = vi.fn();
    testState.user.workspaceUserPreference = {};
  });

  it("drops the caller's routing keys and keeps their sandbox fence and other agents", async () => {
    testState.user.workspaceUserPreference = {
      agentDeviceOverrides: {
        'agent-id': {
          boundDeviceId: 'my-mac',
          executionTarget: 'device',
          localSandbox: true,
          scope: 'self',
        },
        'other-agent': { executionTarget: 'sandbox' },
      },
    };
    const { result } = renderHook(() => useClearExecutionTargetOverride('agent-id'));

    await expect(result.current()).resolves.toBe(true);

    expect(testState.user.updateWorkspaceUserPreference).toHaveBeenCalledWith({
      agentDeviceOverrides: {
        'agent-id': { localSandbox: true },
        'other-agent': { executionTarget: 'sandbox' },
      },
    });
  });

  it('writes nothing when the caller already follows the default', async () => {
    const { result } = renderHook(() => useClearExecutionTargetOverride('agent-id'));

    await expect(result.current()).resolves.toBe(true);

    expect(testState.user.updateWorkspaceUserPreference).not.toHaveBeenCalled();
  });

  it('reports a failed save', async () => {
    testState.user.workspaceUserPreference = {
      agentDeviceOverrides: { 'agent-id': { executionTarget: 'sandbox' } },
    };
    testState.user.updateWorkspaceUserPreference = vi.fn().mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useClearExecutionTargetOverride('agent-id'));

    await expect(result.current()).resolves.toBe(false);

    expect(toast.error).toHaveBeenCalled();
  });
});
