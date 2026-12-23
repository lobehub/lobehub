import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTopicAwareTargetSelect } from './useTopicAwareTargetSelect';

const state = vi.hoisted(() => ({
  activeTopicId: undefined as string | undefined,
  agencyConfig: {} as Record<string, unknown>,
  confirmModal: vi.fn(),
  ensureSandboxWorkspace: vi.fn(),
  getTopicDetail: vi.fn(),
  showError: vi.fn(),
  legacyWorkingDirectory: undefined as string | undefined,
  resolveGatewayDeviceId: vi.fn(),
  selectExecutionTarget: vi.fn(),
  topics: {} as Record<string, Record<string, unknown>>,
  updateAgentConfigById: vi.fn(),
  updateAgentRuntimeEnvConfigById: vi.fn(),
  updateTopicMetadata: vi.fn(),
}));

vi.mock('@lobehub/ui', () => ({
  confirmModal: state.confirmModal,
  toast: { error: state.showError },
}));

vi.mock('@/services/topic', () => ({ topicService: { getTopicDetail: state.getTopicDetail } }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/hooks/useEffectiveWorkingDirectory', () => ({
  useEffectiveWorkingDirectory: () => '/repo',
}));

vi.mock('@/services/electron/localFileService', () => ({
  localFileService: { ensureSandboxWorkspace: state.ensureSandboxWorkspace },
}));

vi.mock('@/hooks/useEffectiveAgencyConfig', () => ({
  useEffectiveAgencyConfig: () => ({ agencyConfig: state.agencyConfig, workspaceScoped: false }),
}));

// Agent store boundary: the raw config holds the remembered per-device picks.
vi.mock('@/store/agent', () => {
  const agentState = () => ({
    agentMap: { 'agent-1': { agencyConfig: state.agencyConfig } },
    localAgentWorkingDirectoryMap: state.legacyWorkingDirectory
      ? { 'agent-1': state.legacyWorkingDirectory }
      : {},
    updateAgentConfigById: state.updateAgentConfigById,
    updateAgentRuntimeEnvConfigById: state.updateAgentRuntimeEnvConfigById,
  });
  return {
    getAgentStoreState: agentState,
    useAgentStore: (selector: (s: object) => unknown) => selector(agentState()),
  };
});

vi.mock('@/store/electron', () => ({
  getElectronStoreState: () => ({ resolveGatewayDeviceId: state.resolveGatewayDeviceId }),
}));

vi.mock('./useCommitWorkingDirectory', () => ({
  useCommitWorkingDirectory: () => ({ commit: vi.fn() }),
}));

// Store boundary: the real topic selectors run against this state.
vi.mock('@/store/chat', () => {
  const chatState = () => ({
    activeTopicId: state.activeTopicId,
    topicDataMap: {},
    topicDetailMap: Object.fromEntries(
      Object.entries(state.topics).map(([id, metadata]) => [
        id,
        { agentId: 'agent-1', id, metadata },
      ]),
    ),
    updateTopicMetadata: state.updateTopicMetadata,
  });
  return {
    useChatStore: Object.assign((selector: (s: object) => unknown) => selector(chatState()), {
      getState: chatState,
    }),
  };
});

const devices = [
  { deviceId: 'device-a', friendlyName: 'Device A' },
  { deviceId: 'device-b', friendlyName: 'Device B' },
];

const renderSelect = (topicId: string | null, currentDeviceId?: string) =>
  renderHook(() =>
    useTopicAwareTargetSelect({
      agentId: 'agent-1',
      currentDeviceId,
      devices,
      selectExecutionTarget: state.selectExecutionTarget,
      topicId,
    }),
  );

beforeEach(() => {
  // The main column's topic stays globally active while a side pane renders another.
  state.activeTopicId = 'main-topic';
  state.agencyConfig = {};
  state.legacyWorkingDirectory = undefined;
  state.ensureSandboxWorkspace.mockReset().mockResolvedValue({ path: undefined });
  state.updateAgentConfigById.mockReset().mockResolvedValue(undefined);
  state.updateAgentRuntimeEnvConfigById.mockReset().mockResolvedValue(undefined);
  state.topics = {
    'main-topic': { boundDeviceId: 'device-b' },
    'pane-topic': { boundDeviceId: 'device-a' },
  };
  state.confirmModal.mockReset();
  state.showError.mockReset();
  state.getTopicDetail
    .mockReset()
    .mockImplementation(async (id: string) => ({ agentId: 'agent-1', metadata: state.topics[id] }));
  state.resolveGatewayDeviceId.mockReset().mockResolvedValue('stable-this-desktop');
  state.selectExecutionTarget.mockReset().mockResolvedValue(true);
  state.updateTopicMetadata.mockReset().mockResolvedValue(undefined);
});

describe('useTopicAwareTargetSelect', () => {
  it('does not apply a new default if the topic is missing', async () => {
    state.topics['pane-topic'] = {};
    state.getTopicDetail.mockResolvedValueOnce(null);
    const { result } = renderSelect('pane-topic');

    await act(() => result.current.selectTarget('sandbox'));

    expect(state.showError).toHaveBeenCalledTimes(1);
    expect(state.selectExecutionTarget).not.toHaveBeenCalled();
    expect(state.updateTopicMetadata).not.toHaveBeenCalled();
  });

  it('preserves session updates that arrive while confirmation is open', async () => {
    state.topics['pane-topic'] = {};
    state.getTopicDetail.mockResolvedValueOnce({
      agentId: 'agent-1',
      metadata: { boundDeviceId: 'device-a', heteroSessionId: 'old' },
    });
    const { result } = renderSelect('pane-topic');
    await act(() => result.current.selectTarget('sandbox'));

    state.topics['pane-topic'] = { boundDeviceId: 'device-a', heteroSessionId: 'new' };
    await act(() => state.confirmModal.mock.calls[0][0].onOk());

    expect(state.updateTopicMetadata).toHaveBeenCalledWith(
      'pane-topic',
      expect.objectContaining({
        heteroSessionCarryover: expect.objectContaining({
          fromDeviceId: 'device-a',
          heteroSessionId: 'new',
        }),
      }),
    );
  });

  it('confirms a server-side pin missing from the pane and carries its session over', async () => {
    state.topics['pane-topic'] = {};
    state.getTopicDetail.mockResolvedValueOnce({
      agentId: 'agent-1',
      metadata: { boundDeviceId: 'device-a', heteroSessionId: 'session-a' },
    });
    const { result } = renderSelect('pane-topic');

    await act(() => result.current.selectTarget('sandbox'));

    expect(state.getTopicDetail).toHaveBeenCalledWith('pane-topic');
    expect(state.confirmModal).toHaveBeenCalledTimes(1);
    expect(state.selectExecutionTarget).not.toHaveBeenCalled();
    expect(state.updateTopicMetadata).not.toHaveBeenCalled();

    state.topics['pane-topic'] = { heteroPermissionMode: 'default' };
    await act(() => state.confirmModal.mock.calls[0][0].onOk());

    expect(state.updateTopicMetadata).toHaveBeenCalledWith(
      'pane-topic',
      expect.objectContaining({
        boundDeviceId: undefined,
        heteroSessionCarryover: expect.objectContaining({
          fromDeviceId: 'device-a',
          heteroSessionId: 'session-a',
        }),
      }),
    );
  });

  it('leaves the target untouched when the binding cannot be checked', async () => {
    state.topics['pane-topic'] = {};
    state.getTopicDetail.mockRejectedValueOnce(new Error('offline'));
    const afterApply = vi.fn();
    const { result } = renderSelect('pane-topic');

    await act(() => result.current.selectTarget('sandbox', undefined, undefined, afterApply));

    expect(state.showError).toHaveBeenCalledWith('saveAgentConfigFail');
    expect(state.selectExecutionTarget).not.toHaveBeenCalled();
    expect(state.updateTopicMetadata).not.toHaveBeenCalled();
    expect(afterApply).not.toHaveBeenCalled();
  });

  // Moving a topic drops its CLI session and cwd, so it must hit the given topic.
  it('moves the given topic to the picked device after confirmation', async () => {
    const { result } = renderSelect('pane-topic');

    expect(result.current.topicDeviceId).toBe('device-a');
    await act(() => result.current.selectTarget('device', 'device-b'));
    expect(state.confirmModal).toHaveBeenCalledTimes(1);

    await act(() => state.confirmModal.mock.calls[0][0].onOk());

    expect(state.updateTopicMetadata).toHaveBeenCalledTimes(1);
    expect(state.updateTopicMetadata).toHaveBeenCalledWith(
      'pane-topic',
      expect.objectContaining({ boundDeviceId: 'device-b', heteroSessionId: undefined }),
    );
    expect(state.selectExecutionTarget).toHaveBeenCalledWith('device', 'device-b', {
      localSandbox: undefined,
    });
  });

  describe('carrying the session across a machine move', () => {
    const SESSION_ON_A = {
      heteroSessionId: 'sess-a',
      heteroSessionIdByWorkingDirectory: { '/Users/me/repo': 'sess-a' },
      workingDirectory: '/Users/me/repo',
    };

    it('stashes the old machine session on a confirmed move instead of dropping it', async () => {
      state.topics = { 'pane-topic': { boundDeviceId: 'device-a', ...SESSION_ON_A } };
      const { result } = renderSelect('pane-topic');

      await act(() => result.current.selectTarget('device', 'device-b'));
      await act(() => state.confirmModal.mock.calls[0][0].onOk());

      expect(state.updateTopicMetadata).toHaveBeenCalledWith(
        'pane-topic',
        expect.objectContaining({
          boundDeviceId: 'device-b',
          heteroSessionCarryover: expect.objectContaining({
            fromDeviceId: 'device-a',
            ...SESSION_ON_A,
          }),
          heteroSessionId: undefined,
          workingDirectory: undefined,
        }),
      );
    });

    // Switching back before the first message must not rebuild anything: the
    // original session resumes as it was.
    it('puts the session back unasked when moved back before any run', async () => {
      state.topics = {
        'pane-topic': {
          boundDeviceId: 'device-b',
          heteroSessionCarryover: { fromDeviceId: 'device-a', ...SESSION_ON_A },
          workingDirectory: '/srv/picked-on-b',
        },
      };
      const { result } = renderSelect('pane-topic');

      await act(() => result.current.selectTarget('device', 'device-a'));

      expect(state.confirmModal).not.toHaveBeenCalled();
      expect(state.selectExecutionTarget).toHaveBeenCalledWith('device', 'device-a', {
        localSandbox: undefined,
      });
      expect(state.updateTopicMetadata).toHaveBeenCalledWith(
        'pane-topic',
        expect.objectContaining({
          boundDeviceId: 'device-a',
          heteroSessionCarryover: undefined,
          ...SESSION_ON_A,
        }),
      );
    });

    it('keeps the stash when moved on to a third machine before any run', async () => {
      const carryover = { fromDeviceId: 'device-a', ...SESSION_ON_A };
      state.topics = {
        'pane-topic': { boundDeviceId: 'device-b', heteroSessionCarryover: carryover },
      };
      const { result } = renderSelect('pane-topic');

      await act(() => result.current.selectTarget('device', 'device-c'));

      expect(state.confirmModal).not.toHaveBeenCalled();
      expect(state.updateTopicMetadata).toHaveBeenCalledWith(
        'pane-topic',
        expect.objectContaining({ boundDeviceId: 'device-c', heteroSessionCarryover: carryover }),
      );
    });
  });

  it('switches the agent target without touching any topic when the conversation has none', async () => {
    const { result } = renderSelect(null);

    expect(result.current.topicDeviceId).toBeUndefined();
    await act(() => result.current.selectTarget('device', 'device-a'));

    expect(state.confirmModal).not.toHaveBeenCalled();
    expect(state.updateTopicMetadata).not.toHaveBeenCalled();
    expect(state.selectExecutionTarget).toHaveBeenCalledWith('device', 'device-a', {
      localSandbox: undefined,
    });
  });

  it('keeps the topic pin when the picked device is the one it already runs on', async () => {
    const { result } = renderSelect('pane-topic');

    await act(() => result.current.selectTarget('device', 'device-a'));

    expect(state.confirmModal).not.toHaveBeenCalled();
    expect(state.updateTopicMetadata).not.toHaveBeenCalled();
    expect(state.selectExecutionTarget).toHaveBeenCalledWith('device', 'device-a', {
      localSandbox: undefined,
    });
  });

  // Regression: a cwd with no recorded machine kept following the agent
  // default, so the chip named whichever device was picked last.
  it('pins a topic with an unrecorded machine to the device the user picks', async () => {
    state.topics = { 'legacy-topic': { workingDirectory: '/Users/other/repo' } };
    const { result } = renderSelect('legacy-topic');

    await act(() => result.current.selectTarget('device', 'device-a'));

    expect(state.confirmModal).not.toHaveBeenCalled();
    expect(state.selectExecutionTarget).toHaveBeenCalledWith('device', 'device-a', {
      localSandbox: undefined,
    });
    expect(state.updateTopicMetadata).toHaveBeenCalledWith('legacy-topic', {
      boundDeviceId: 'device-a',
    });
  });

  it('does not pin a topic with an unrecorded machine to the cloud sandbox', async () => {
    state.topics = { 'legacy-topic': { workingDirectory: '/Users/other/repo' } };
    const { result } = renderSelect('legacy-topic');

    await act(() => result.current.selectTarget('sandbox'));

    expect(state.updateTopicMetadata).not.toHaveBeenCalled();
  });

  // Regression: a failed target save still rebound the topic, so the topic and
  // the agent settings disagreed about where the next run goes.
  it('leaves an unrecorded topic unpinned when the target save fails', async () => {
    state.topics = { 'legacy-topic': { workingDirectory: '/Users/other/repo' } };
    state.selectExecutionTarget.mockResolvedValue(false);
    const { result } = renderSelect('legacy-topic');

    await act(() => result.current.selectTarget('device', 'device-a'));

    expect(state.updateTopicMetadata).not.toHaveBeenCalled();
  });

  // Regression: before the gateway connects, `currentDeviceId` is the install's
  // fallback UUID; pinning it routes later turns to a device that no longer exists.
  it('pins a local pick to the stable device id rather than the cached one', async () => {
    state.topics = { 'legacy-topic': { workingDirectory: '/Users/other/repo' } };
    const { result } = renderSelect('legacy-topic', 'fallback-uuid');

    await act(() => result.current.selectTarget('local'));

    expect(state.updateTopicMetadata).toHaveBeenCalledWith('legacy-topic', {
      boundDeviceId: 'stable-this-desktop',
    });
  });

  // T-14161: the persistent-sandbox row moves the conversation onto the drive
  // only once the target is really switched.
  describe('afterApply', () => {
    it('runs once the target is saved', async () => {
      const afterApply = vi.fn(async () => {});
      const { result } = renderSelect(null);

      await act(() => result.current.selectTarget('sandbox', undefined, undefined, afterApply));

      expect(afterApply).toHaveBeenCalledTimes(1);
    });

    it('does not run when the target was not saved', async () => {
      state.selectExecutionTarget.mockResolvedValue(false);
      const afterApply = vi.fn(async () => {});
      const { result } = renderSelect(null);

      await act(() => result.current.selectTarget('sandbox', undefined, undefined, afterApply));

      expect(afterApply).not.toHaveBeenCalled();
    });

    it('waits for a topic on another machine to be moved, and not before', async () => {
      const afterApply = vi.fn(async () => {});
      const { result } = renderSelect('pane-topic');

      await act(() => result.current.selectTarget('sandbox', undefined, undefined, afterApply));
      // Asked first; a cancelled move changes nothing.
      expect(afterApply).not.toHaveBeenCalled();

      await act(() => state.confirmModal.mock.calls[0][0].onOk());
      expect(afterApply).toHaveBeenCalledTimes(1);
    });
  });
  // Switching devices in a new conversation must land on "Not selected"
  // instead of a path from an earlier pick showing up next to the new device.
  describe('working directory on a device switch', () => {
    const rememberedOn = (deviceId: string, path: string) => ({
      boundDeviceId: 'device-a',
      executionTarget: 'device',
      workingDirByDevice: { [deviceId]: { path } },
    });

    it('clears the directory remembered for the device switched to', async () => {
      state.agencyConfig = rememberedOn('device-b', '/srv/old');
      const { result } = renderSelect(null);

      await act(() => result.current.selectTarget('device', 'device-b'));

      expect(state.updateAgentConfigById).toHaveBeenCalledWith(
        'agent-1',
        { agencyConfig: { workingDirByDevice: { 'device-b': undefined } } },
        { replaceWorkingDirDeviceIds: ['device-b'] },
      );
    });

    it('clears the legacy per-agent directory when switching to this computer', async () => {
      state.agencyConfig = { boundDeviceId: 'device-a', executionTarget: 'device' };
      state.legacyWorkingDirectory = '/Users/me/old';
      const { result } = renderSelect(null, 'this-desktop');

      await act(() => result.current.selectTarget('local'));

      expect(state.updateAgentRuntimeEnvConfigById).toHaveBeenCalledWith('agent-1', {
        workingDirectory: undefined,
      });
    });

    it('clears the directory when leaving the cloud sandbox for a device', async () => {
      state.agencyConfig = {
        executionTarget: 'sandbox',
        workingDirByDevice: { 'device-a': { path: '/srv/old' } },
      };
      const { result } = renderSelect(null);

      await act(() => result.current.selectTarget('device', 'device-a'));

      expect(state.updateAgentConfigById).toHaveBeenCalledTimes(1);
    });

    it('keeps the directory when the same device is picked again', async () => {
      state.agencyConfig = rememberedOn('device-a', '/srv/current');
      const { result } = renderSelect(null);

      await act(() => result.current.selectTarget('device', 'device-a'));

      expect(state.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it('keeps the directory when the switch was not saved', async () => {
      state.agencyConfig = rememberedOn('device-b', '/srv/old');
      state.selectExecutionTarget.mockResolvedValue(false);
      const { result } = renderSelect(null);

      await act(() => result.current.selectTarget('device', 'device-b'));

      expect(state.updateAgentConfigById).not.toHaveBeenCalled();
    });

    // Existing conversations keep their own switching rules.
    it('leaves agent-level directories alone when a topic is moved', async () => {
      state.agencyConfig = rememberedOn('device-b', '/srv/old');
      const { result } = renderSelect('pane-topic');

      await act(() => result.current.selectTarget('device', 'device-b'));
      await act(() => state.confirmModal.mock.calls[0][0].onOk());

      expect(state.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it('leaves agent-level directories alone for a topic not yet on a device', async () => {
      state.agencyConfig = rememberedOn('device-b', '/srv/old');
      state.topics = { 'fresh-topic': {} };
      const { result } = renderSelect('fresh-topic');

      await act(() => result.current.selectTarget('device', 'device-b'));

      expect(state.updateAgentConfigById).not.toHaveBeenCalled();
    });

    it('gives a sandboxed local switch its fresh workspace after clearing', async () => {
      state.agencyConfig = { boundDeviceId: 'device-a', executionTarget: 'device' };
      state.legacyWorkingDirectory = '/Users/me/old';
      state.ensureSandboxWorkspace.mockResolvedValue({ path: '/sandbox/agent-1' });
      const { result } = renderSelect(null, 'this-desktop');

      await act(() => result.current.selectTarget('local', undefined, true));

      expect(state.updateAgentRuntimeEnvConfigById).toHaveBeenCalledWith('agent-1', {
        workingDirectory: undefined,
      });
      // Written after the clear, despite the old directory being configured.
      expect(state.ensureSandboxWorkspace).toHaveBeenCalledTimes(1);
    });
  });
});
