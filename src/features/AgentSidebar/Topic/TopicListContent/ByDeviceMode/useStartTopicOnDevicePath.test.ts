import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useStartTopicOnDevicePath } from './useStartTopicOnDevicePath';

const testState = vi.hoisted(() => ({
  commitAgentDefault: vi.fn(async () => {}),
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

vi.mock('@/store/electron', () => ({
  useElectronStore: (selector: (s: { gatewayDeviceInfo?: { deviceId?: string } }) => unknown) =>
    selector({ gatewayDeviceInfo: { deviceId: testState.currentDeviceId } }),
}));

const openDraft = vi.fn();
const render = () =>
  renderHook(() => useStartTopicOnDevicePath({ agentId: 'agent-id', openDraft })).result.current;

describe('useStartTopicOnDevicePath', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
});
