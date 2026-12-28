import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resetInflightWakes } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';
import { createLocalFileScopeKey, createLocalFileTabId } from '@/store/chat/slices/portal/helpers';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';

import Body from './Body';

const mockToastError = vi.hoisted(() => vi.fn());
const mockToastWarning = vi.hoisted(() => vi.fn());

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  isDesktop: true,
}));

vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const factories: ((original: typeof importOriginal) => unknown)[] = [
    async (importOriginal) => ({
      ...((await importOriginal()) as Record<string, unknown>),
      cx: (...args: unknown[]) => args.filter(Boolean).join(' '),
    }),
    () => ({
      ActionIcon: () => null,
      Center: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      Empty: ({ description }: { description?: ReactNode }) => <div>{description}</div>,
      Flexbox: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      Icon: () => null,
      Image: ({ alt, src }: { alt?: string; src?: string }) => <img alt={alt} src={src} />,
      Markdown: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
      Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
    }),
    () => ({
      Tabs: () => null,
      Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
      toast: {
        error: mockToastError,
        warning: mockToastWarning,
      },
      ToggleGroup: () => null,
    }),
  ];
  const merged: Record<string, unknown> = { ...actual };
  for (const factory of factories) {
    const part = (await factory(importOriginal)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(part)) if (value !== actual[key]) merged[key] = value;
  }
  return merged;
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('@/components/CodeEditorPane', () => ({
  default: ({ onSave }: { onSave?: () => void }) => (
    <div>
      <textarea data-testid="code-editor" />
      {onSave && (
        <button data-testid="code-editor-save" type="button" onClick={() => void onSave()}>
          save
        </button>
      )}
    </div>
  ),
}));

const mockIsHtmlFile = vi.hoisted(() => vi.fn(() => false));

vi.mock('@/components/HtmlPreview', () => ({
  InlineHtmlPreview: ({ baseUrl }: { baseUrl?: string }) => (
    <iframe data-base-url={baseUrl} title="html-preview" />
  ),
  isHtmlFile: mockIsHtmlFile,
}));

vi.mock('@/components/Loading/CircleLoading', () => ({
  default: () => <div data-testid="loading" />,
}));

const mockUseClientDataSWR = vi.hoisted(() => vi.fn());
const mockProjectFileService = vi.hoisted(() => ({
  getLocalFilePreview: vi.fn(),
  // The toolbar breadcrumb reads the project index to offer sibling files.
  getProjectFileIndex: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/libs/swr', () => ({
  useClientDataSWR: mockUseClientDataSWR,
}));

vi.mock('@/services/projectFile', () => ({
  projectFileService: mockProjectFileService,
}));

const mockUseFetchPreview = vi.hoisted(() => vi.fn());
const mockPreview = vi.hoisted(() => ({ current: undefined as unknown }));
const mockBeginSave = vi.hoisted(() => vi.fn(() => vi.fn()));
const mockRefreshPreview = vi.hoisted(() => vi.fn());
const mockWakeManagedDevice = vi.hoisted(() => vi.fn());
let deviceListVersion = 0;
const deviceListListeners = vi.hoisted(() => new Set<() => void>());
const notifyDeviceList = () => {
  deviceListVersion += 1;
  for (const listener of deviceListListeners) listener();
};
const mockDeviceList = vi.hoisted(() => {
  let value = {
    data: undefined as Array<Record<string, unknown>> | undefined,
    error: undefined as unknown,
    isConfirmed: false,
    isLoading: false,
    isValidating: false,
    mutate: vi.fn(async () => undefined as Array<Record<string, unknown>> | undefined),
  };
  return {
    get current() {
      return value;
    },
    set current(next) {
      value = next;
      notifyDeviceList();
    },
  };
});

vi.mock('@/services/device', () => ({
  deviceService: {
    touchDeviceActivity: vi.fn().mockResolvedValue({ active: true, success: true }),
    wakeManagedDevice: mockWakeManagedDevice,
  },
}));

vi.mock('@/store/device/useDeviceList', () => ({
  useDeviceList: () => {
    useSyncExternalStore(
      (listener) => {
        deviceListListeners.add(listener);
        return () => deviceListListeners.delete(listener);
      },
      () => deviceListVersion,
    );
    return mockDeviceList.current;
  },
}));

vi.mock('@/store/localFilePreview', () => ({
  useLocalFilePreview: (target: unknown) => (target ? mockPreview.current : undefined),
  useLocalFilePreviewStore: (selector: (state: unknown) => unknown) =>
    selector({
      beginSave: mockBeginSave,
      refreshPreview: mockRefreshPreview,
      useFetchPreview: mockUseFetchPreview,
    }),
}));

const syncResult = (overrides: Record<string, unknown> = {}) => ({
  error: undefined,
  isHydrated: true,
  isLoading: false,
  isValidating: false,
  revalidate: vi.fn(),
  ...overrides,
});

vi.mock('@/utils/skillMarkdown', () => ({
  parseSkillMarkdownFrontmatter: (content: string) => ({ body: content }),
  parseSkillMarkdownMetadata: () => [],
}));

vi.mock('./MarkdownImage', () => ({
  default: () => null,
}));

vi.mock('./PublishHtmlArtifactButton', () => ({
  PublishHtmlArtifactLiveBar: () => null,
  PublishHtmlArtifactProvider: ({ children }: { children: ReactNode }) => children,
  PublishHtmlArtifactTrigger: () => null,
}));

let chatStateVersion = 0;
const chatStateListeners = vi.hoisted(() => new Set<() => void>());
const notifyChatState = () => {
  chatStateVersion += 1;
  for (const listener of chatStateListeners) listener();
};
const mockClearPortalStack = vi.hoisted(() => vi.fn());
const mockChatState = vi.hoisted(() => {
  let value = {} as Record<PropertyKey, unknown>;
  return {
    get current() {
      return value;
    },
    set current(next) {
      value = next;
      notifyChatState();
    },
  };
});

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: Record<PropertyKey, unknown>) => unknown) => {
    useSyncExternalStore(
      (listener) => {
        chatStateListeners.add(listener);
        return () => chatStateListeners.delete(listener);
      },
      () => chatStateVersion,
    );
    return selector(mockChatState.current);
  },
}));

vi.mock('@/store/chat/selectors', () => {
  const getCurrentWorkingDirectory = (state: Record<PropertyKey, unknown>) => {
    const activeAgentId = state.activeAgentId as string | undefined;
    const activeTopicId = state.activeTopicId as string | undefined;
    const topicDataMap = state.topicDataMap as
      | Record<string, { items?: Array<{ id: string; metadata?: { workingDirectory?: string } }> }>
      | undefined;

    return topicDataMap?.[`agent_${activeAgentId}`]?.items?.find(
      (topic) => topic.id === activeTopicId,
    )?.metadata?.workingDirectory;
  };

  const openLocalFiles = (state: Record<PropertyKey, unknown>) => {
    const files =
      (state.openLocalFiles as
        | Array<{
            allowExternalFilePreview?: boolean;
            filePath: string;
            id?: string;
            workingDirectory: string;
          }>
        | undefined) ?? [];
    const workingDirectory = getCurrentWorkingDirectory(state);

    return workingDirectory
      ? files.filter(
          (file) => file.allowExternalFilePreview || file.workingDirectory === workingDirectory,
        )
      : files;
  };

  return {
    chatPortalSelectors: {
      currentLocalFile: (state: Record<PropertyKey, unknown>) => {
        const files = openLocalFiles(state);
        const activeLocalFileId = state.activeLocalFileId as string | undefined;
        const activeLocalFilePath = state.activeLocalFilePath as string | undefined;

        return (
          files.find((file) => file.id === activeLocalFileId) ??
          files.find((file) => file.filePath === activeLocalFilePath) ??
          files[0]
        );
      },
      localFileBuffer: (tabId: string) => (state: Record<PropertyKey, unknown>) =>
        (state.localFileBuffers as Record<string, string> | undefined)?.[tabId],
      openLocalFiles,
    },
    // The HTML preview reaches the project-file index, which only keeps itself
    // live while a run is writing to the tree. No run in these cases.
    operationSelectors: {
      isAgentRuntimeRunning: () => false,
    },
  };
});

const projectAFileId = createLocalFileTabId({
  filePath: '/project-a/a.ts',
  workingDirectory: '/project-a',
});

const createChatState = (activeTopicId: 'topic-a' | 'topic-b') => ({
  activeAgentId: 'agent-1',
  activeLocalFileId: projectAFileId,
  activeLocalFileIdsByScope: {
    [createLocalFileScopeKey('/project-a')]: projectAFileId,
  },
  activeLocalFilePath: '/project-a/a.ts',
  activeTopicId,
  clearPortalStack: mockClearPortalStack,
  saveLocalFile: vi.fn(),
  setLocalFileBuffer: vi.fn(),
  openLocalFiles: [
    {
      filePath: '/project-a/a.ts',
      id: projectAFileId,
      workingDirectory: '/project-a',
    },
  ],
  topicDataMap: {
    [topicMapKey({ agentId: 'agent-1' })]: {
      currentPage: 1,
      hasMore: false,
      items: [
        {
          id: 'topic-a',
          metadata: { workingDirectory: '/project-a' },
        },
        {
          id: 'topic-b',
          metadata: { workingDirectory: '/project-b' },
        },
      ],
      pageSize: 20,
      total: 2,
    },
  },
});

describe('LocalFile Body', () => {
  beforeEach(() => {
    resetInflightWakes();
    mockClearPortalStack.mockClear();
    mockToastError.mockClear();
    mockToastWarning.mockClear();
    mockBeginSave.mockReset();
    mockBeginSave.mockImplementation(() => vi.fn());
    mockRefreshPreview.mockReset();
    mockWakeManagedDevice.mockReset();
    mockDeviceList.current = {
      data: undefined,
      error: undefined,
      isConfirmed: false,
      isLoading: false,
      isValidating: false,
      mutate: vi.fn(async () => undefined),
    };
    mockProjectFileService.getLocalFilePreview.mockClear();
    mockIsHtmlFile.mockReset();
    mockIsHtmlFile.mockReturnValue(false);
    mockUseClientDataSWR.mockClear();
    mockUseClientDataSWR.mockReturnValue({ isLoading: true, mutate: vi.fn() });
    mockPreview.current = undefined;
    mockUseFetchPreview.mockReset();
    mockUseFetchPreview.mockReturnValue(syncResult({ isLoading: true }));
  });

  it('closes the LocalFile portal when the current project has no visible local-file tabs', async () => {
    mockChatState.current = createChatState('topic-b');

    render(<Body />);

    await waitFor(() => {
      expect(mockClearPortalStack).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps the LocalFile portal open when the current project has an active local-file tab', () => {
    mockChatState.current = createChatState('topic-a');

    render(<Body />);

    expect(screen.getByTestId('loading')).toBeInTheDocument();
    expect(mockClearPortalStack).not.toHaveBeenCalled();
  });

  it('keeps user-approved external preview tabs visible outside the current project scope', () => {
    const externalFileId = createLocalFileTabId({
      filePath: '/tmp/worktree-switcher-demo.html',
      workingDirectory: '/tmp',
    });
    mockChatState.current = {
      ...createChatState('topic-a'),
      activeLocalFileId: externalFileId,
      activeLocalFilePath: '/tmp/worktree-switcher-demo.html',
      openLocalFiles: [
        {
          allowExternalFilePreview: true,
          filePath: '/tmp/worktree-switcher-demo.html',
          id: externalFileId,
          workingDirectory: '/tmp',
        },
      ],
    };

    render(<Body />);

    expect(screen.getByTestId('loading')).toBeInTheDocument();
    expect(mockClearPortalStack).not.toHaveBeenCalled();
    expect(mockUseFetchPreview).toHaveBeenCalledWith(
      {
        allowExternalFile: true,
        deviceId: undefined,
        filePath: '/tmp/worktree-switcher-demo.html',
        sandboxTopicId: undefined,
        workingDirectory: '/tmp',
      },
      true,
    );
  });

  it('paints nothing — not a spinner — while the persisted preview is still being read', () => {
    mockChatState.current = createChatState('topic-a');
    mockUseFetchPreview.mockReturnValue(syncResult({ isHydrated: false, isLoading: true }));

    render(<Body />);

    expect(screen.queryByTestId('loading')).toBeNull();
    expect(screen.queryByText('workingPanel.localFile.error')).toBeNull();
  });

  it('paints the persisted text preview before the refresh answers', () => {
    mockChatState.current = createChatState('topic-a');
    mockPreview.current = { content: 'cached', contentType: 'text/plain', type: 'text' };
    mockUseFetchPreview.mockReturnValue(syncResult({ isValidating: true }));

    render(<Body />);

    expect(screen.getByTestId('code-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('loading')).toBeNull();
  });

  it('keeps a cached text preview on screen when the background refresh fails', () => {
    mockChatState.current = createChatState('topic-a');
    mockPreview.current = { content: 'cached', contentType: 'text/plain', type: 'text' };
    mockUseFetchPreview.mockReturnValue(syncResult({ error: new Error('Failed to fetch') }));

    render(<Body />);

    expect(screen.getByTestId('code-editor')).toBeInTheDocument();
    expect(screen.queryByText('workingPanel.localFile.error')).toBeNull();
  });

  it('surfaces a refresh failure over a cached non-text preview', () => {
    mockChatState.current = createChatState('topic-a');
    mockPreview.current = { blob: new Blob(['png']), contentType: 'image/png', type: 'image' };
    mockUseFetchPreview.mockReturnValue(syncResult({ error: new Error('File not found') }));

    render(<Body />);

    expect(screen.getByText('workingPanel.localFile.error')).toBeInTheDocument();
  });

  it('passes the HTML preview its resource base URL', () => {
    const htmlFileId = createLocalFileTabId({
      filePath: '/project-a/pages/index.html',
      workingDirectory: '/project-a',
    });
    mockIsHtmlFile.mockReturnValue(true);
    mockChatState.current = {
      ...createChatState('topic-a'),
      activeLocalFileId: htmlFileId,
      activeLocalFilePath: '/project-a/pages/index.html',
      openLocalFiles: [
        {
          filePath: '/project-a/pages/index.html',
          id: htmlFileId,
          workingDirectory: '/project-a',
        },
      ],
    };
    mockPreview.current = {
      content: '<link rel="stylesheet" href="../assets/app.css">',
      contentType: 'text/html',
      resourceBaseUrl: 'localfile://preview-session/pages/',
      type: 'text',
    };
    mockUseFetchPreview.mockReturnValue(syncResult());

    render(<Body />);

    expect(screen.getByTitle('html-preview')).toHaveAttribute(
      'data-base-url',
      'localfile://preview-session/pages/',
    );
  });

  it('preserves a queued save across file tab switches and writes the original file when the cloud machine wakes', async () => {
    const cloudTabA = createLocalFileTabId({
      deviceId: 'cloud-1',
      filePath: '/project-a/a.ts',
      workingDirectory: '/project-a',
    });
    const localTabB = createLocalFileTabId({
      filePath: '/project-a/b.ts',
      workingDirectory: '/project-a',
    });
    const commitSavedA = vi.fn();
    mockBeginSave.mockReturnValue(commitSavedA);
    mockWakeManagedDevice.mockReturnValue(new Promise(() => {}));

    const sleepingDevice = {
      deviceId: 'cloud-1',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      online: false,
      scope: 'personal',
    };
    mockDeviceList.current = {
      data: [sleepingDevice],
      error: undefined,
      isConfirmed: true,
      isLoading: false,
      isValidating: false,
      mutate: vi.fn(async () => mockDeviceList.current.data),
    };
    mockPreview.current = { content: 'cached content', contentType: 'text/plain', type: 'text' };
    mockUseFetchPreview.mockReturnValue(syncResult());

    const saveLocalFile = vi.fn().mockResolvedValue('updated a.ts');
    const setLocalFileBuffer = vi.fn();
    mockChatState.current = {
      ...createChatState('topic-a'),
      activeLocalFileId: cloudTabA,
      activeLocalFilePath: '/project-a/a.ts',
      localFileBuffers: { [cloudTabA]: 'updated a.ts' },
      openLocalFiles: [
        {
          deviceId: 'cloud-1',
          filePath: '/project-a/a.ts',
          id: cloudTabA,
          workingDirectory: '/project-a',
        },
        {
          filePath: '/project-a/b.ts',
          id: localTabB,
          workingDirectory: '/project-a',
        },
      ],
      saveLocalFile,
      setLocalFileBuffer,
    };

    const { rerender } = render(<Body />);

    fireEvent.click(screen.getByTestId('code-editor-save'));

    await waitFor(() => {
      expect(mockWakeManagedDevice).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText('workingPanel.localFile.cloudWaking.savingNotice')).toBeInTheDocument();
    expect(saveLocalFile).not.toHaveBeenCalled();

    // Switch away to another tab (even on local/different device) before wake completes.
    mockChatState.current = {
      ...mockChatState.current,
      activeLocalFileId: localTabB,
      activeLocalFilePath: '/project-a/b.ts',
    };
    rerender(<Body />);

    expect(screen.queryByText('workingPanel.localFile.cloudWaking.savingNotice')).toBeNull();

    // Cloud machine comes online while the user is still viewing tab B.
    act(() => {
      mockDeviceList.current = {
        ...mockDeviceList.current,
        data: [{ ...sleepingDevice, online: true }],
      };
      rerender(<Body />);
    });

    await waitFor(() => {
      expect(saveLocalFile).toHaveBeenCalledWith({
        deviceId: 'cloud-1',
        filePath: '/project-a/a.ts',
        workingDirectory: '/project-a',
      });
    });
    expect(commitSavedA).toHaveBeenCalledWith('updated a.ts');
    expect(setLocalFileBuffer).toHaveBeenCalledWith(cloudTabA, undefined);
  });

  it('surfaces wake refusal for a queued save even after switching away to another tab', async () => {
    const cloudTabA = createLocalFileTabId({
      deviceId: 'cloud-1',
      filePath: '/project-a/a.ts',
      workingDirectory: '/project-a',
    });
    const localTabB = createLocalFileTabId({
      filePath: '/project-a/b.ts',
      workingDirectory: '/project-a',
    });
    let rejectWake!: (error: unknown) => void;
    mockWakeManagedDevice.mockReturnValue(
      new Promise((_, reject) => {
        rejectWake = reject;
      }),
    );

    const sleepingDevice = {
      deviceId: 'cloud-1',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      online: false,
      scope: 'personal',
    };
    mockDeviceList.current = {
      data: [sleepingDevice],
      error: undefined,
      isConfirmed: true,
      isLoading: false,
      isValidating: false,
      mutate: vi.fn(async () => mockDeviceList.current.data),
    };
    mockPreview.current = { content: 'cached content', contentType: 'text/plain', type: 'text' };
    mockUseFetchPreview.mockReturnValue(syncResult());

    const setLocalFileBuffer = vi.fn();
    mockChatState.current = {
      ...createChatState('topic-a'),
      activeLocalFileId: cloudTabA,
      activeLocalFilePath: '/project-a/a.ts',
      localFileBuffers: { [cloudTabA]: 'updated a.ts' },
      openLocalFiles: [
        {
          deviceId: 'cloud-1',
          filePath: '/project-a/a.ts',
          id: cloudTabA,
          workingDirectory: '/project-a',
        },
        {
          filePath: '/project-a/b.ts',
          id: localTabB,
          workingDirectory: '/project-a',
        },
      ],
      saveLocalFile: vi.fn(),
      setLocalFileBuffer,
    };

    const { rerender } = render(<Body />);
    fireEvent.click(screen.getByTestId('code-editor-save'));
    await waitFor(() => expect(mockWakeManagedDevice).toHaveBeenCalledTimes(1));

    // Switch away to local tab B before the wake fails.
    mockChatState.current = {
      ...mockChatState.current,
      activeLocalFileId: localTabB,
      activeLocalFilePath: '/project-a/b.ts',
    };
    rerender(<Body />);

    await act(async () => {
      rejectWake(new Error('MANAGED_DEVICE_QUOTA_EXCEEDED'));
    });

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'heteroAgent.executionTarget.wakeRunningLimit',
        }),
      );
    });
    expect(setLocalFileBuffer).not.toHaveBeenCalled();
  });

  it('drops a queued save when its tab is closed before the cloud machine wakes', async () => {
    const cloudTabA = createLocalFileTabId({
      deviceId: 'cloud-1',
      filePath: '/project-a/a.ts',
      workingDirectory: '/project-a',
    });
    const localTabB = createLocalFileTabId({
      filePath: '/project-a/b.ts',
      workingDirectory: '/project-a',
    });
    mockWakeManagedDevice.mockReturnValue(new Promise(() => {}));

    const sleepingDevice = {
      deviceId: 'cloud-1',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      online: false,
      scope: 'personal',
    };
    mockDeviceList.current = {
      data: [sleepingDevice],
      error: undefined,
      isConfirmed: true,
      isLoading: false,
      isValidating: false,
      mutate: vi.fn(async () => mockDeviceList.current.data),
    };
    mockPreview.current = { content: 'cached content', contentType: 'text/plain', type: 'text' };
    mockUseFetchPreview.mockReturnValue(syncResult());

    const saveLocalFile = vi.fn().mockResolvedValue('updated a.ts');
    mockChatState.current = {
      ...createChatState('topic-a'),
      activeLocalFileId: cloudTabA,
      activeLocalFilePath: '/project-a/a.ts',
      localFileBuffers: { [cloudTabA]: 'updated a.ts' },
      openLocalFiles: [
        {
          deviceId: 'cloud-1',
          filePath: '/project-a/a.ts',
          id: cloudTabA,
          workingDirectory: '/project-a',
        },
        {
          filePath: '/project-a/b.ts',
          id: localTabB,
          workingDirectory: '/project-a',
        },
      ],
      saveLocalFile,
      setLocalFileBuffer: vi.fn(),
    };

    const { rerender } = render(<Body />);
    fireEvent.click(screen.getByTestId('code-editor-save'));
    await waitFor(() => expect(mockWakeManagedDevice).toHaveBeenCalledTimes(1));

    // Close cloudTabA before wake completes.
    mockChatState.current = {
      ...mockChatState.current,
      activeLocalFileId: localTabB,
      activeLocalFilePath: '/project-a/b.ts',
      localFileBuffers: {},
      openLocalFiles: [
        {
          filePath: '/project-a/b.ts',
          id: localTabB,
          workingDirectory: '/project-a',
        },
      ],
    };
    rerender(<Body />);

    act(() => {
      mockDeviceList.current = {
        ...mockDeviceList.current,
        data: [{ ...sleepingDevice, online: true }],
      };
      rerender(<Body />);
    });

    expect(saveLocalFile).not.toHaveBeenCalled();
  });
});
