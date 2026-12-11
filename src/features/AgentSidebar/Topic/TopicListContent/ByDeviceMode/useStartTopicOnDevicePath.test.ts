import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useStartTopicOnDevicePath } from './useStartTopicOnDevicePath';

const testState = vi.hoisted(() => ({
  agent: undefined as { visibility?: string; workspaceId?: string } | undefined,
  canEditContent: true,
  canEditResource: true,
  commitAgentDefault: vi.fn(async () => {}),
  devices: [] as { deviceId: string; scope: 'personal' | 'workspace' }[],
  setPendingSandboxSelection: vi.fn(),
  setPendingTopicRepos: vi.fn(),
  currentDeviceId: 'this-machine' as string | undefined,
  effective: {
    agencyConfig: undefined as Record<string, unknown> | undefined,
    workspaceScoped: false,
  },
  isDesktop: true,
  isPreferenceLoading: false,
  selectExecutionTarget: vi.fn(async () => true),
  toastError: vi.fn(),
}));

vi.mock('@lobechat/const', () => ({
  get isDesktop() {
    return testState.isDesktop;
  },
}));

vi.mock('@lobehub/ui', () => ({ toast: { error: testState.toastError } }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock('@/features/ChatInput/ControlBar/useCommitWorkingDirectory', () => ({
  useCommitWorkingDirectory: () => ({
    commitAgentDefault: testState.commitAgentDefault,
    isPreferenceLoading: testState.isPreferenceLoading,
  }),
}));

vi.mock('@/features/ChatInput/hooks/useSelectExecutionTarget', () => ({
  useSelectExecutionTarget: () => testState.selectExecutionTarget,
}));

vi.mock('@/hooks/useEffectiveAgencyConfig', () => ({
  useEffectiveAgencyConfig: () => testState.effective,
}));

vi.mock('@/features/ResourcePermission/useResourceAccess', () => ({
  useResourceAccess: () => ({
    canEditResource: testState.canEditResource,
    isAccessResolved: true,
  }),
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({ allowed: testState.canEditContent }),
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) =>
    selector({ agentMap: testState.agent ? { 'agent-id': testState.agent } : {} }),
}));

vi.mock('@/store/agent/selectors', () => ({
  builtinAgentSelectors: { inboxAgentId: () => 'inbox' },
}));

vi.mock('@/store/chat/pendingSandboxSelection', () => ({
  setPendingSandboxSelection: testState.setPendingSandboxSelection,
}));

vi.mock('@/store/chat/pendingTopicRepos', () => ({
  setPendingTopicRepos: testState.setPendingTopicRepos,
}));

vi.mock('@/store/device', () => ({
  deviceSelectors: { deviceList: (s: { devices: unknown }) => s.devices },
  useDeviceStore: (selector: (s: { devices: unknown }) => unknown) =>
    selector({ devices: testState.devices }),
}));

vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (s: { gatewayDeviceInfo?: { deviceId?: string } }) => unknown) =>
    selector({ gatewayDeviceInfo: { deviceId: testState.currentDeviceId } }),
}));

const openDraft = vi.fn();
const renderAction = () =>
  renderHook(() => useStartTopicOnDevicePath({ agentId: 'agent-id', openDraft })).result.current;
const render = () => renderAction().startOnDevicePath;

describe('useStartTopicOnDevicePath', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    testState.agent = undefined;
    testState.canEditContent = true;
    testState.canEditResource = true;
    testState.devices = [];
    testState.currentDeviceId = 'this-machine';
    testState.effective = { agencyConfig: undefined, workspaceScoped: false };
    testState.isDesktop = true;
    testState.isPreferenceLoading = false;
    testState.selectExecutionTarget.mockResolvedValue(true);
  });

  it('moves the agent to the folder device, sets the folder there, then opens a draft', async () => {
    testState.effective.agencyConfig = { executionTarget: 'local' };

    await render()('device-b', '/Users/me/lobehub');

    expect(testState.selectExecutionTarget).toHaveBeenCalledWith('device', 'device-b');
    expect(testState.commitAgentDefault).toHaveBeenCalledWith('/Users/me/lobehub', {
      deviceId: 'device-b',
      rethrow: true,
      showErrorMessage: false,
    });
    expect(openDraft).toHaveBeenCalledWith();
    expect(testState.selectExecutionTarget.mock.invocationCallOrder[0]).toBeLessThan(
      testState.commitAgentDefault.mock.invocationCallOrder[0],
    );
  });

  it('drops a cloud repository or sandbox picked in an earlier blank composer', async () => {
    // Both outrank the folder when the first send creates the topic.
    await render()('device-b', '/repo');

    expect(testState.setPendingTopicRepos).toHaveBeenCalledWith('agent-id', []);
    expect(testState.setPendingSandboxSelection).toHaveBeenCalledWith('agent-id');
    expect(testState.setPendingTopicRepos.mock.invocationCallOrder[0]).toBeLessThan(
      openDraft.mock.invocationCallOrder[0],
    );
  });

  it("picks this machine as the local target on this desktop's own folder", async () => {
    testState.effective.agencyConfig = { boundDeviceId: 'device-b', executionTarget: 'device' };

    await render()('this-machine', '/repo');

    expect(testState.selectExecutionTarget).toHaveBeenCalledWith('local', undefined);
    expect(testState.commitAgentDefault).toHaveBeenCalledWith(
      '/repo',
      expect.objectContaining({ deviceId: 'this-machine' }),
    );
  });

  it('keeps the target when the agent already runs on that device', async () => {
    testState.effective.agencyConfig = { boundDeviceId: 'device-b', executionTarget: 'device' };

    await render()('device-b', '/repo');

    expect(testState.selectExecutionTarget).not.toHaveBeenCalled();
    expect(testState.commitAgentDefault).toHaveBeenCalled();
    expect(openDraft).toHaveBeenCalled();
  });

  it('stops before writing the folder when the device pick is refused', async () => {
    testState.selectExecutionTarget.mockResolvedValue(false);

    await render()('device-b', '/repo');

    expect(testState.commitAgentDefault).not.toHaveBeenCalled();
    expect(openDraft).not.toHaveBeenCalled();
  });

  it('reports a failed folder save and leaves the open conversation alone', async () => {
    testState.commitAgentDefault.mockRejectedValueOnce(new Error('save failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await render()('device-b', '/repo');

    expect(testState.toastError).toHaveBeenCalledWith('saveAgentConfigFail');
    expect(openDraft).not.toHaveBeenCalled();
  });

  describe('workspace agent', () => {
    beforeEach(() => {
      testState.agent = { workspaceId: 'ws-1' };
      testState.devices = [
        { deviceId: 'shared-device', scope: 'workspace' },
        { deviceId: 'my-laptop', scope: 'personal' },
      ];
    });

    it("offers this desktop's folder even without edit access", () => {
      testState.canEditResource = false;

      expect(renderAction().getAvailability('this-machine')).toBe('ok');
    });

    it('needs edit access for a workspace device folder, and writes nothing without it', async () => {
      testState.canEditResource = false;
      const { getAvailability, startOnDevicePath } = renderAction();

      expect(getAvailability('shared-device')).toBe('noEditAccess');
      await startOnDevicePath('shared-device', '/repo');
      expect(testState.selectExecutionTarget).not.toHaveBeenCalled();
      expect(testState.commitAgentDefault).not.toHaveBeenCalled();
    });

    it('offers a workspace device folder to a member who can edit', () => {
      expect(renderAction().getAvailability('shared-device')).toBe('ok');
    });

    it("never offers another member-personal device's folder", () => {
      expect(renderAction().getAvailability('my-laptop')).toBe('unavailable');
    });
  });
});
