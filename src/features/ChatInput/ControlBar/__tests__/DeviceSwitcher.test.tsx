import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import DeviceSwitcher from '../DeviceSwitcher';

const state = vi.hoisted(() => ({
  activeTopicId: undefined as string | undefined,
  refreshTopic: vi.fn(),
  pendingNewTopicDirectory: undefined as
    { agentId: string; projectWorkingDirectoryId: string } | undefined,
  setPendingNewTopicDirectory: vi.fn(),
  topics: {} as Record<
    string,
    {
      metadata?: { boundDeviceId?: string };
      projectId?: string;
      projectWorkingDirectoryId?: string;
    }
  >,
}));

const directoryState = vi.hoisted(() => ({
  all: [] as { deviceId: string; id: string; projectId: string }[],
  directoriesMap: {} as Record<string, { deviceId: string; id: string; projectId: string }[]>,
}));

const directories = vi.hoisted(() => [
  { deviceId: 'device-a', id: 'dir-a', projectId: 'project-1' },
  { deviceId: 'device-b', id: 'dir-b', projectId: 'project-1' },
]);

const pickerProps = vi.hoisted(() => ({ current: undefined as any }));
const heteroThrowForAgent = vi.hoisted(() => ({ current: undefined as string | undefined }));

const move = vi.hoisted(() => ({
  confirm: vi.fn<(options: { onOk: () => Promise<void> }) => void>(),
  error: vi.fn(),
  moveTopic: vi.fn(),
  navigate: vi.fn(),
  refreshDevices: vi.fn(),
  wake: vi.fn(),
}));

vi.mock('@lobehub/ui', async (original) => ({
  ...(await original<object>()),
  confirmModal: move.confirm,
  toast: { error: move.error },
}));
vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => move.navigate,
}));
vi.mock('@/services/device', () => ({ deviceService: { wakeManagedDevice: move.wake } }));
vi.mock('@/store/device/useDeviceList', () => ({
  useDeviceList: () => ({ mutate: move.refreshDevices }),
}));

vi.mock('../../store', () => ({
  useChatInputStore: (selector: (s: object) => unknown) => selector({ topicId: undefined }),
}));

vi.mock('@/store/chat', () => {
  const useChatStore = (selector: (s: unknown) => unknown) => selector(state);
  useChatStore.getState = () => state;
  return { useChatStore };
});

vi.mock('@/store/chat/selectors', () => ({
  topicSelectors: {
    getTopicById: (id: string) => (s: typeof state) => s.topics[id],
  },
}));

vi.mock('@/store/projectWorkingDirectory', () => ({
  useProjectDirectories: (projectId?: string) =>
    projectId ? (directoryState.directoriesMap[projectId] ?? []) : directoryState.all,
  useProjectDirectoryStore: (selector: (s: object) => unknown) =>
    selector({
      directoriesMap: directoryState.directoriesMap,
      moveTopic: move.moveTopic,
      useFetchDirectories: () => undefined,
    }),
}));

vi.mock('../useBlankProjectAuto', () => ({ useBlankProjectAuto: () => undefined }));

vi.mock('../HeteroDeviceSwitcher', () => ({
  default: ({ agentId }: { agentId: string }) => {
    if (heteroThrowForAgent.current === agentId) {
      throw new Error('useConversationStore must be used within ConversationProvider');
    }
    return <div>general-picker</div>;
  },
}));

vi.mock('../ProjectDeviceSwitcher', () => ({
  default: (props: any) => {
    pickerProps.current = props;
    return <div>project-picker:{props.directoryId}</div>;
  },
}));

describe('DeviceSwitcher', () => {
  beforeEach(() => {
    state.activeTopicId = undefined;
    state.pendingNewTopicDirectory = undefined;
    state.setPendingNewTopicDirectory.mockClear();
    state.topics = {};
    pickerProps.current = undefined;
    heteroThrowForAgent.current = undefined;
    directoryState.all = directories;
    directoryState.directoriesMap = { 'project-1': directories };
  });

  // A device subgroup's "+" stages a blank conversation in that device's
  // directory; the composer must show that device, not the agent default.
  it('shows the staged project directory for a blank conversation', () => {
    state.pendingNewTopicDirectory = { agentId: 'agent-1', projectWorkingDirectoryId: 'dir-b' };

    render(<DeviceSwitcher agentId="agent-1" />);

    expect(screen.getByText('project-picker:dir-b')).toBeInTheDocument();
    expect(pickerProps.current.directories).toEqual(directories);
  });

  // The project-keyed entry is still loading (or failed) on a first visit; the
  // warm scope-wide rows already know the project's devices.
  it("falls back to the scope-wide rows until the project's own entry loads", () => {
    const otherProject = { deviceId: 'device-c', id: 'dir-c', projectId: 'project-2' };
    directoryState.all = [...directories, otherProject];
    directoryState.directoriesMap = {};
    state.pendingNewTopicDirectory = { agentId: 'agent-1', projectWorkingDirectoryId: 'dir-b' };

    render(<DeviceSwitcher agentId="agent-1" />);

    expect(screen.getByText('project-picker:dir-b')).toBeInTheDocument();
    expect(pickerProps.current.directories).toEqual(directories);
  });

  it('restages the blank conversation when another device is picked', () => {
    state.pendingNewTopicDirectory = { agentId: 'agent-1', projectWorkingDirectoryId: 'dir-b' };

    render(<DeviceSwitcher agentId="agent-1" />);
    pickerProps.current.onSelect({ directory: directories[0], label: 'Device A' });

    expect(state.setPendingNewTopicDirectory).toHaveBeenCalledWith({
      agentId: 'agent-1',
      projectWorkingDirectoryId: 'dir-a',
    });
  });

  it("ignores a staging made on another agent's conversation", () => {
    state.pendingNewTopicDirectory = { agentId: 'agent-2', projectWorkingDirectoryId: 'dir-b' };

    render(<DeviceSwitcher agentId="agent-1" />);

    expect(screen.getByText('general-picker')).toBeInTheDocument();
  });

  it('leaves an open plain topic on the general picker', () => {
    state.activeTopicId = 'topic-1';
    state.topics = { 'topic-1': {} };
    state.pendingNewTopicDirectory = { agentId: 'agent-1', projectWorkingDirectoryId: 'dir-b' };

    render(<DeviceSwitcher agentId="agent-1" />);

    expect(screen.getByText('general-picker')).toBeInTheDocument();
  });

  it('moves a started topic only after confirmation and the sleeping destination comes online', async () => {
    state.activeTopicId = 'topic-1';
    state.topics = { 'topic-1': { projectId: 'project-1', projectWorkingDirectoryId: 'dir-a' } };
    const device = {
      deviceId: 'device-b',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      online: false,
      scope: 'workspace',
    };
    const presence =
      Promise.withResolvers<{ deviceId: string; online: boolean; scope: string }[]>();
    move.refreshDevices.mockReturnValueOnce(presence.promise);

    render(<DeviceSwitcher agentId="agent-1" />);
    pickerProps.current.onSelect({ device, directory: directories[1], label: 'Device B' });
    expect(move.wake).not.toHaveBeenCalled();
    expect(move.moveTopic).not.toHaveBeenCalled();

    const confirmed = move.confirm.mock.lastCall![0].onOk();
    await waitFor(() => expect(move.refreshDevices).toHaveBeenCalled());
    expect(move.wake).toHaveBeenCalledWith({ deviceId: 'device-b', scope: 'workspace' });
    expect(move.moveTopic).not.toHaveBeenCalled();
    presence.resolve([{ ...device, online: true }]);
    await confirmed;
    expect(move.moveTopic).toHaveBeenCalledWith({ directoryId: 'dir-b', topicId: 'topic-1' });
  });

  it.each([
    ['MANAGED_DEVICE_FUNDS_EXHAUSTED', 'wakeNoDeviceTime'],
    ['MANAGED_DEVICE_QUOTA_EXCEEDED', 'wakeRunningLimit'],
  ])('explains %s and offers usage settings without moving the topic', async (code, key) => {
    state.activeTopicId = 'topic-1';
    state.topics = { 'topic-1': { projectId: 'project-1', projectWorkingDirectoryId: 'dir-a' } };
    move.wake.mockRejectedValueOnce(new Error(code));
    move.moveTopic.mockClear();

    render(<DeviceSwitcher agentId="agent-1" />);
    pickerProps.current.onSelect({
      device: {
        deviceId: 'device-b',
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        online: false,
        scope: 'workspace',
      },
      directory: directories[1],
      label: 'Device B',
    });
    await move.confirm.mock.lastCall![0].onOk();

    expect(move.moveTopic).not.toHaveBeenCalled();
    const notification = move.error.mock.lastCall![0];
    expect(notification.title).toBe(`heteroAgent.executionTarget.${key}`);
    expect(notification.actions[0].label).toBe('heteroAgent.executionTarget.wakeUpgradeAction');
    notification.actions[0].onClick();
    expect(move.navigate).toHaveBeenCalledWith('/settings/usage');
  });

  // Acceptance (T-14984): a project conversation running on the agent's own
  // device, in its own working directory, read 云端沙箱 on its chip.
  it('shows the machine a project conversation without a folder ran on', () => {
    state.activeTopicId = 'topic-1';
    state.topics = {
      'topic-1': { metadata: { boundDeviceId: 'device-a' }, projectId: 'project-1' },
    };

    render(<DeviceSwitcher agentId="agent-1" />);

    expect(screen.getByText('general-picker')).toBeInTheDocument();
  });

  it('keeps a sandbox project conversation on the project picker', () => {
    state.activeTopicId = 'topic-1';
    state.topics = { 'topic-1': { projectId: 'project-1' } };

    render(<DeviceSwitcher agentId="agent-1" />);

    expect(screen.queryByText('general-picker')).not.toBeInTheDocument();
  });

  it('degrades silently inside SafeBoundary when HeteroDeviceSwitcher throws and resets on agent switch', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    heteroThrowForAgent.current = 'agent-broken';

    try {
      const { rerender } = render(
        <div>
          <DeviceSwitcher agentId="agent-broken" placement="bottomLeft" />
          <div>composer-still-alive</div>
        </div>,
      );

      expect(screen.getByText('composer-still-alive')).toBeInTheDocument();
      expect(screen.queryByText('general-picker')).not.toBeInTheDocument();

      rerender(
        <div>
          <DeviceSwitcher agentId="agent-healthy" placement="bottomLeft" />
          <div>composer-still-alive</div>
        </div>,
      );

      expect(screen.getByText('general-picker')).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });
});
