/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CSSProperties, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskListOriginContext } from '../shared/taskListOrigin';
import CreateTaskInlineEntry from './CreateTaskInlineEntry';

const locationMock = vi.hoisted(() => ({ state: undefined as unknown }));

// No router is mounted here; the task-list origin reads the history state.
vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLocation: () => ({ state: locationMock.state }),
}));

const permissionMock = vi.hoisted(() => ({
  allowed: true,
}));

const focusMock = vi.hoisted(() => vi.fn());
const createTaskMock = vi.hoisted(() => vi.fn());
const insertNewlineMock = vi.hoisted(() => vi.fn());
const editorMarkdownMock = vi.hoisted(() => ({ value: '' }));
const editorJsonMock = vi.hoisted(() => ({ value: {} as unknown }));
const analyzeIntentMock = vi.hoisted(() => vi.fn());
const synthesizeInstructionMock = vi.hoisted(() => vi.fn());
const navigateMock = vi.hoisted(() => vi.fn());
const toastSuccessMock = vi.hoisted(() => vi.fn());
const toastErrorMock = vi.hoisted(() => vi.fn());
const createGoalModalMock = vi.hoisted(() => vi.fn());
const activeWorkspaceMock = vi.hoisted(() => ({
  id: 'workspace-1' as string | undefined,
}));
const workspaceMembersMock = vi.hoisted(() => ({
  isLoading: false,
  members: [{ role: 'member', userId: 'user-1' }],
}));

// `useEditor` is `useMemo(() => createEditor(), [])`, so each call site owns one
// stable instance. The composer and the review step each hold their own, and the
// review step's is seeded from `editorData` — a shared read-only stub would let
// the composer's text stand in for the confirmed instruction.
vi.mock('@lobehub/editor/react', async () => {
  const { useRef } = await import('react');
  return {
    useEditor: () => {
      const ref = useRef<Record<string, unknown> | null>(null);
      if (!ref.current) {
        const seeded: { json?: unknown; markdown?: string } = {};
        ref.current = {
          // Back to unseeded, not to empty: `editorMarkdownMock.value` stands
          // for what the user typed, and the composer clears itself on mount.
          cleanDocument: () => {
            seeded.markdown = undefined;
            seeded.json = undefined;
          },
          focus: focusMock,
          getDocument: (format: string) =>
            format === 'markdown'
              ? (seeded.markdown ?? editorMarkdownMock.value)
              : (seeded.json ?? editorJsonMock.value),
          getLexicalEditor: () => undefined,
          setDocument: (format: string, value: unknown) => {
            if (format !== 'markdown') {
              seeded.json = value;
              return;
            }
            // A real editor builds its own rich text from the markdown, so the
            // mirror it hands back afterwards carries the same content.
            seeded.markdown = String(value);
            seeded.json = {
              root: {
                children: String(value)
                  .split('\n')
                  .map((line) => ({ children: [{ text: line, type: 'text' }], type: 'paragraph' })),
                type: 'root',
              },
            };
          },
        };
      }
      return ref.current;
    },
  };
});

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { error: toastErrorMock, success: toastSuccessMock },
}));

vi.mock('@/features/EditorCanvas', () => ({
  EditorCanvas: ({
    disabled,
    editor,
    editorData,
    style,
  }: {
    disabled?: boolean;
    editor?: { setDocument?: (format: string, value: unknown) => void };
    editorData?: { content?: string; editorData?: unknown };
    style?: CSSProperties;
  }) => {
    // Mirrors EditorDataMode: the rich-text mirror wins, and the markdown is
    // only read when there is no mirror to load.
    if (editorData && editor?.setDocument) {
      if (editorData.editorData) editor.setDocument('json', editorData.editorData);
      else if (editorData.content) editor.setDocument('markdown', editorData.content);
    }
    return (
      <textarea
        data-disabled={String(!!disabled)}
        data-padding-bottom={String(style?.paddingBottom)}
        data-testid="task-editor"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.defaultPrevented) insertNewlineMock();
        }}
      />
    );
  },
}));

vi.mock('@/services/task', () => ({
  taskService: {
    analyzeIntent: analyzeIntentMock,
    synthesizeInstruction: synthesizeInstructionMock,
  },
}));

vi.mock('@/features/AgentGoals/CreateGoalModal', () => ({
  createGoalModal: createGoalModalMock,
}));

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => navigateMock,
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({
    allowed: permissionMock.allowed,
    reason: permissionMock.allowed ? '' : 'requires member',
  }),
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => activeWorkspaceMock.id,
}));

vi.mock('@/business/client/hooks/useFetchWorkspaceMembers', () => ({
  useFetchWorkspaceMembers: () => ({ isLoading: workspaceMembersMock.isLoading }),
}));

vi.mock('@/business/client/hooks/useWorkspaceMembers', () => ({
  useWorkspaceMembers: () => workspaceMembersMock.members,
}));

vi.mock('@/store/task', () => ({
  useTaskStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      createTask: createTaskMock,
      isCreatingTask: false,
    }),
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      updateSystemStatus: vi.fn(),
    }),
}));

const userSettingsMock = vi.hoisted(() => ({ general: {} as Record<string, unknown> }));

// Filing under a project is covered by `CreateTaskInlineEntry.project.test.tsx`.
vi.mock('../features/ProjectSelector', () => ({ default: () => null }));
vi.mock('@/store/project', () => ({
  useLoadedProjectList: () => [],
  useProjectStore: (selector: (s: unknown) => unknown) =>
    selector({ useFetchProjectList: () => ({ isValidating: false }) }),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      preference: { lab: {} },
      settings: { general: userSettingsMock.general },
      user: { id: 'self-user' },
    }),
}));

// The label picker reads the label registry; its own behavior is covered by
// `labelPickerModel.test.ts`.
vi.mock('@/features/TaskLabels/TaskLabelPicker', () => ({
  default: ({ children }: { children?: ReactNode }) => <div data-testid="labels">{children}</div>,
}));

vi.mock('../features/TaskPriorityTag', () => ({
  default: ({ children }: { children?: ReactNode }) => (
    <div data-testid="priority">{children ?? 'priority'}</div>
  ),
}));

/**
 * The run-location / working-directory cluster talks to the device list, the
 * workspace preference and the agent store. Stubbed here so this suite stays
 * about the composer's own contract — which is that whatever the cluster hands
 * over is what reaches `createTask`, and that an untouched composer sends
 * nothing at all. The cluster's own rendering is covered by its own suite.
 */
const executionControlsMock = vi.hoisted(() => ({
  value: undefined as undefined | { boundDeviceId?: string },
}));

vi.mock('../features/TaskExecutionControls', () => ({
  default: ({
    onChange,
    value,
  }: {
    onChange: (execution?: { boundDeviceId?: string }) => void;
    value?: { boundDeviceId?: string };
  }) => {
    executionControlsMock.value = value;
    return (
      <div data-pinned={value?.boundDeviceId ?? ''} data-testid="execution-controls">
        <span data-testid="pin-device" onClick={() => onChange({ boundDeviceId: 'device-a' })} />
        <span data-testid="unpin-device" onClick={() => onChange(undefined)} />
      </div>
    );
  },
}));

vi.mock('../features/AssigneeAgentSelector', () => ({
  default: ({
    children,
    currentAgentId,
    onChange,
  }: {
    children: ReactNode;
    currentAgentId?: string;
    onChange?: (id: string) => void;
  }) => (
    <div data-current-agent-id={currentAgentId ?? ''} data-testid="agent-selector">
      {children}
      <span data-testid="select-agent" onClick={() => onChange?.('agent-1')} />
    </div>
  ),
}));

vi.mock('../features/AssigneeMemberSelector', () => ({
  default: ({
    children,
    currentUserId,
    onChange,
  }: {
    children: ReactNode;
    currentUserId?: string;
    onChange?: (id: string | null) => void;
  }) => (
    <div data-current-user-id={currentUserId ?? ''} data-testid="member-selector">
      {children}
      <span data-testid="select-member" onClick={() => onChange?.('user-1')} />
      <span data-testid="clear-member" onClick={() => onChange?.(null)} />
    </div>
  ),
}));

vi.mock('../features/AssigneeAvatar', () => ({
  default: () => <div />,
}));

vi.mock('../features/AssigneeUserAvatar', () => ({
  default: () => <div />,
}));

vi.mock('../shared/useUserDisplayMeta', () => ({
  useUserDisplayMeta: () => undefined,
}));

vi.mock('../features/TaskVisibilityTag', () => ({
  default: ({
    children,
    lockedReason,
    visibility,
  }: {
    children?: ReactNode;
    lockedReason?: string;
    visibility: 'private' | 'public';
  }) => (
    <button
      data-locked={String(Boolean(lockedReason))}
      data-testid="visibility-trigger"
      data-visibility={visibility}
    >
      {children}
    </button>
  ),
}));

vi.mock('../shared/useAgentDisplayMeta', () => ({
  useAgentDisplayMeta: () => undefined,
}));

vi.mock('../shared/useAgentVisibility', () => ({
  useAgentVisibility: (agentId?: string) => (agentId === 'agent-private' ? 'private' : undefined),
}));

const clearReading = {
  clarifications: [],
  confidence: 'high' as const,
  kind: 'task' as const,
  refinedInstruction: 'Write a project plan for Q3.',
  summary: 'You want a project plan.',
  title: 'Write the Q3 project plan',
};

describe('CreateTaskInlineEntry', () => {
  beforeEach(() => {
    permissionMock.allowed = true;
    analyzeIntentMock.mockReset();
    synthesizeInstructionMock.mockReset();
    // The second reading is the normal path: it rewrites the brief with the
    // answers folded in, so the confirmed task carries no Q&A appendix.
    synthesizeInstructionMock.mockResolvedValue({
      instruction: 'Write the Q3 plan for lobe-chat.',
      title: 'Write the Q3 project plan',
    });
    navigateMock.mockReset();
    locationMock.state = undefined;
    toastSuccessMock.mockReset();
    toastErrorMock.mockReset();
    createGoalModalMock.mockReset();
    activeWorkspaceMock.id = 'workspace-1';
    workspaceMembersMock.isLoading = false;
    workspaceMembersMock.members = [{ role: 'member', userId: 'user-1' }];
    focusMock.mockReset();
    createTaskMock.mockReset();
    createTaskMock.mockResolvedValue({ identifier: 'task-1' });
    editorMarkdownMock.value = '';
    editorJsonMock.value = {};
    insertNewlineMock.mockReset();
    userSettingsMock.general = {};
    localStorage.clear();
  });

  it('renders the task editor as disabled when the user cannot create content', () => {
    permissionMock.allowed = false;

    render(<CreateTaskInlineEntry variant="hero" />);

    expect(screen.getByTestId('task-editor')).toHaveAttribute('data-disabled', 'true');
    expect(focusMock).not.toHaveBeenCalled();
  });

  it('clears the private-agent visibility lock when switching to the all-tasks create form', () => {
    const { rerender } = render(
      <CreateTaskInlineEntry lockAssignee agentId="agent-private" variant="hero" />,
    );

    expect(screen.getByTestId('visibility-trigger')).toHaveAttribute('data-locked', 'true');

    rerender(<CreateTaskInlineEntry variant="hero" />);

    expect(screen.getByTestId('visibility-trigger')).toHaveAttribute('data-locked', 'false');
  });

  it('uses the compact default editor padding and aligned action controls', () => {
    const { container } = render(<CreateTaskInlineEntry variant="hero" />);

    const editor = screen.getByTestId('task-editor');
    expect(editor.parentElement).toHaveStyle({ padding: '8px 12px 0' });
    expect(editor).toHaveAttribute('data-padding-bottom', '8');

    const assigneeControl = screen.getByText('createTask.assignee').parentElement;
    expect(assigneeControl?.style.getPropertyValue('--lobe-flex-height')).toBe('22px');
    expect(assigneeControl?.style.getPropertyValue('--lobe-flex-padding-block')).toBe('3px');

    const attachmentAction = container
      .querySelector('svg.lucide-paperclip')
      ?.closest<HTMLElement>('button');
    expect(attachmentAction).toBeEnabled();
    expect(attachmentAction?.parentElement?.style.getPropertyValue('--lobe-flex-align')).toBe(
      'center',
    );

    const visibilityTrigger = screen.getByTestId('visibility-trigger');
    expect(visibilityTrigger.nextElementSibling).toHaveTextContent('createTask.submit');
  });

  it('keeps the roomier editor padding and chips when the user chose loose density', () => {
    userSettingsMock.general = { interfaceDensity: 'loose' };

    render(<CreateTaskInlineEntry variant="hero" />);

    const editor = screen.getByTestId('task-editor');
    expect(editor.parentElement).toHaveStyle({ padding: '12px 16px 0' });
    expect(editor).toHaveAttribute('data-padding-bottom', '12');

    const assigneeControl = screen.getByText('createTask.assignee').parentElement;
    expect(assigneeControl?.style.getPropertyValue('--lobe-flex-height')).toBe('24px');
  });

  it('captures Cmd+Enter before the editor inserts a newline and submits the task', async () => {
    editorMarkdownMock.value = 'Write a project plan';
    analyzeIntentMock.mockResolvedValue(clearReading);

    render(<CreateTaskInlineEntry variant="hero" />);

    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

    expect(insertNewlineMock).not.toHaveBeenCalled();
    await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
  });

  it('shows a failed create inline next to the submit button and keeps the draft', async () => {
    editorMarkdownMock.value = 'Write a project plan';
    analyzeIntentMock.mockResolvedValue(clearReading);
    createTaskMock.mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<CreateTaskInlineEntry variant="hero" />);
    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

    // A corner toast is far from the composer and gone in seconds; the failure
    // belongs on the surface that stays open with the user's draft.
    expect(await screen.findByText('createTask.createFailedRetry')).toBeInTheDocument();
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('task-editor')).toBeInTheDocument();
  });

  it('submits agent and member assignments together', async () => {
    editorMarkdownMock.value = 'Coordinate the release';
    render(<CreateTaskInlineEntry variant="hero" />);

    fireEvent.click(screen.getByTestId('select-agent'));
    fireEvent.click(screen.getByTestId('select-member'));
    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

    await waitFor(() =>
      expect(createTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({ assigneeAgentId: 'agent-1', assigneeUserId: 'user-1' }),
      ),
    );
  });

  it('assigns a new workspace task to its creator by default', async () => {
    workspaceMembersMock.members = [
      { role: 'member', userId: 'user-1' },
      { role: 'member', userId: 'self-user' },
    ];
    editorMarkdownMock.value = 'Coordinate the release';
    render(<CreateTaskInlineEntry variant="hero" />);

    expect(screen.getByTestId('member-selector')).toHaveAttribute(
      'data-current-user-id',
      'self-user',
    );
    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

    await waitFor(() =>
      expect(createTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({ assigneeUserId: 'self-user' }),
      ),
    );
  });

  it('holds creation until the member directory resolves the creator default', async () => {
    workspaceMembersMock.isLoading = true;
    workspaceMembersMock.members = [];
    editorMarkdownMock.value = 'Coordinate the release';
    const { rerender } = render(<CreateTaskInlineEntry variant="hero" />);

    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(createTaskMock).not.toHaveBeenCalled();

    workspaceMembersMock.isLoading = false;
    workspaceMembersMock.members = [{ role: 'member', userId: 'self-user' }];
    rerender(<CreateTaskInlineEntry placeholder="loaded" variant="hero" />);

    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });
    await waitFor(() =>
      expect(createTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({ assigneeUserId: 'self-user' }),
      ),
    );
  });

  it('does not default to a creator whose role cannot be a task assignee', () => {
    workspaceMembersMock.members = [{ role: 'viewer', userId: 'self-user' }];
    render(<CreateTaskInlineEntry variant="hero" />);

    expect(screen.getByTestId('member-selector')).toHaveAttribute('data-current-user-id', '');
  });

  it('keeps an explicitly cleared member unassigned across a draft reload', async () => {
    workspaceMembersMock.members = [{ role: 'member', userId: 'self-user' }];
    editorMarkdownMock.value = 'Coordinate the release';
    const { unmount } = render(<CreateTaskInlineEntry variant="hero" />);

    fireEvent.click(screen.getByTestId('clear-member'));
    await waitFor(() => {
      const draft = JSON.parse(
        localStorage.getItem('lobehub:task-create-draft:workspace-1:all') || '{}',
      );
      expect(draft.assigneeUserId).toBeNull();
    });

    unmount();
    render(<CreateTaskInlineEntry variant="hero" />);

    await waitFor(() =>
      expect(screen.getByTestId('member-selector')).toHaveAttribute('data-current-user-id', ''),
    );
  });

  it('persists the responsible member when the scoped agent is locked', async () => {
    editorMarkdownMock.value = 'Coordinate the release';
    render(<CreateTaskInlineEntry lockAssignee agentId="agent-locked" variant="hero" />);

    fireEvent.click(screen.getByTestId('select-member'));

    await waitFor(() => {
      const draft = JSON.parse(
        localStorage.getItem('lobehub:task-create-draft:workspace-1:agent-locked') || '{}',
      );
      expect(draft).toMatchObject({ assigneeUserId: 'user-1' });
    });
  });

  it('creates the task with no execution config when no run location is pinned', async () => {
    editorMarkdownMock.value = 'Coordinate the release';
    render(<CreateTaskInlineEntry variant="hero" />);

    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

    // The whole point of the contract: an untouched composer must create the
    // ordinary task it always did — the run inherits the assignee agent.
    await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
    expect('config' in createTaskMock.mock.calls[0][0]).toBe(false);
  });

  it('sends the pinned device as the task execution config', async () => {
    editorMarkdownMock.value = 'Coordinate the release';
    render(<CreateTaskInlineEntry variant="hero" />);

    fireEvent.click(screen.getByTestId('pin-device'));
    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

    await waitFor(() =>
      expect(createTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({
          config: {
            execution: {
              boundDeviceId: 'device-a',
              repos: null,
              workingDirectory: null,
              workingDirectoryConfig: null,
            },
          },
        }),
      ),
    );
  });

  it('keeps the pinned device in the draft and drops it when unpinned', async () => {
    // The draft is only written once there is something to restore.
    editorMarkdownMock.value = 'Coordinate the release';
    const { rerender } = render(<CreateTaskInlineEntry variant="hero" />);
    fireEvent.click(screen.getByTestId('pin-device'));

    await waitFor(() => {
      const draft = JSON.parse(
        localStorage.getItem('lobehub:task-create-draft:workspace-1:all') || '{}',
      );
      expect(draft.execution).toEqual({ boundDeviceId: 'device-a' });
    });

    rerender(<CreateTaskInlineEntry placeholder="reload" variant="hero" />);
    fireEvent.click(screen.getByTestId('unpin-device'));

    await waitFor(() =>
      expect(screen.getByTestId('execution-controls')).toHaveAttribute('data-pinned', ''),
    );
    await waitFor(() => {
      const draft = JSON.parse(
        localStorage.getItem('lobehub:task-create-draft:workspace-1:all') || '{}',
      );
      expect(draft.execution).toBeUndefined();
    });
  });

  it('resets member assignment and draft persistence when the workspace changes', async () => {
    editorMarkdownMock.value = 'Coordinate the release';
    const { rerender } = render(<CreateTaskInlineEntry variant="hero" />);

    fireEvent.click(screen.getByTestId('select-member'));
    await waitFor(() => {
      const draft = JSON.parse(
        localStorage.getItem('lobehub:task-create-draft:workspace-1:all') || '{}',
      );
      expect(draft).toMatchObject({ assigneeUserId: 'user-1' });
    });

    activeWorkspaceMock.id = 'workspace-2';
    // The real workspace hook publishes a store update. Change one prop here
    // as well so the memoized test component observes the mocked hook value.
    rerender(<CreateTaskInlineEntry placeholder="New workspace" variant="hero" />);

    await waitFor(() =>
      expect(screen.getByTestId('member-selector')).toHaveAttribute('data-current-user-id', ''),
    );
    await waitFor(() => {
      const draft = JSON.parse(
        localStorage.getItem('lobehub:task-create-draft:workspace-2:all') || '{}',
      );
      expect(draft.assigneeUserId).toBeUndefined();
    });
  });

  it('drops the previous scope’s run location when the destination has no draft', async () => {
    // The composer stays mounted across a workspace/agent switch, and the reset
    // runs before the destination draft is read — a scope with no draft returns
    // early, so the run location has to be part of the baseline. Otherwise the
    // new scope inherits a device (or a directory) picked for the old one and
    // creates its task there, where it may not even be reachable.
    editorMarkdownMock.value = 'Coordinate the release';
    const { rerender } = render(<CreateTaskInlineEntry variant="hero" />);

    fireEvent.click(screen.getByTestId('pin-device'));
    await waitFor(() =>
      expect(screen.getByTestId('execution-controls')).toHaveAttribute('data-pinned', 'device-a'),
    );

    activeWorkspaceMock.id = 'workspace-3';
    // The real workspace hook publishes a store update. Change one prop here as
    // well so the memoized test component observes the mocked hook value.
    rerender(<CreateTaskInlineEntry placeholder="Empty workspace" variant="hero" />);

    await waitFor(() =>
      expect(screen.getByTestId('execution-controls')).toHaveAttribute('data-pinned', ''),
    );
    await waitFor(() => {
      const draft = JSON.parse(
        localStorage.getItem('lobehub:task-create-draft:workspace-3:all') || '{}',
      );
      expect(draft.execution).toBeUndefined();
    });
  });

  it('drops an incompatible restored member when the assigned agent is private', async () => {
    localStorage.setItem(
      'lobehub:task-create-draft:workspace-1:all',
      JSON.stringify({
        assigneeAgentId: 'agent-private',
        assigneeUserId: 'user-1',
        markdown: 'Coordinate a private task',
        visibility: 'public',
      }),
    );

    render(<CreateTaskInlineEntry variant="hero" />);

    await waitFor(() => {
      expect(screen.getByTestId('agent-selector')).toHaveAttribute(
        'data-current-agent-id',
        'agent-private',
      );
      expect(screen.getByTestId('member-selector')).toHaveAttribute('data-current-user-id', '');
      expect(screen.getByTestId('visibility-trigger')).toHaveAttribute(
        'data-visibility',
        'private',
      );
    });
  });

  it('drops a restored member who is no longer assignable in the workspace', async () => {
    workspaceMembersMock.members = [{ role: 'viewer', userId: 'user-1' }];
    localStorage.setItem(
      'lobehub:task-create-draft:workspace-1:all',
      JSON.stringify({
        assigneeUserId: 'user-1',
        markdown: 'Coordinate a workspace task',
        visibility: 'public',
      }),
    );

    render(<CreateTaskInlineEntry variant="hero" />);

    await waitFor(() =>
      expect(screen.getByTestId('member-selector')).toHaveAttribute('data-current-user-id', ''),
    );
  });
  it('confirms the task exists once it is created, and offers a way to open it', async () => {
    editorMarkdownMock.value = 'Write a project plan';
    analyzeIntentMock.mockResolvedValue(clearReading);
    createTaskMock.mockResolvedValue({
      id: 'task_9',
      identifier: 'TASK-9',
      name: 'Write the Q3 project plan',
    });

    render(<CreateTaskInlineEntry variant="hero" />);
    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

    // Creating leaves the user on the list, so the spinner blinking out was the
    // only other signal — the flow ended with nothing saying the task existed.
    // (The visible name rides the i18n interpolation, which this suite's `t`
    // stub collapses to the key, so the assertion is on the action instead.)
    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledTimes(1));

    // Opening is an offer, not the next step. The toast's action slot is
    // right-aligned and shrink-wrapped by the component, so the link rides in
    // the description instead — same column as the task name.
    const { actions, description } = toastSuccessMock.mock.calls[0][0];
    expect(actions).toBeUndefined();

    render(description as ReactNode);
    fireEvent.click(screen.getByText('taskIntent.openCreated'));
    expect(navigateMock).toHaveBeenCalledWith(expect.stringContaining('/task/TASK-9/'), {
      state: undefined,
    });
  });

  it('opens the created task with the list it was created from as its origin', async () => {
    editorMarkdownMock.value = 'Write a project plan';
    analyzeIntentMock.mockResolvedValue(clearReading);
    createTaskMock.mockResolvedValue({
      id: 'task_9',
      identifier: 'TASK-9',
      name: 'Write the Q3 project plan',
    });

    render(
      <TaskListOriginContext value={'/tasks?collection=mine'}>
        <CreateTaskInlineEntry variant="hero" />
      </TaskListOriginContext>,
    );
    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledTimes(1));

    // The toast renders outside the list, so the origin rides in the closure.
    const { description } = toastSuccessMock.mock.calls[0][0];
    render(description as ReactNode);
    fireEvent.click(screen.getByText('taskIntent.openCreated'));
    expect(navigateMock).toHaveBeenCalledWith(expect.stringContaining('/task/TASK-9/'), {
      state: { taskListOrigin: '/tasks?collection=mine' },
    });
  });

  it('confirms every creation path, not only the straight-through one', async () => {
    editorMarkdownMock.value = 'Write a project plan';
    createTaskMock.mockResolvedValue({
      id: 'task_9',
      identifier: 'TASK-9',
      name: 'Write the Q3 project plan',
    });
    analyzeIntentMock.mockResolvedValue({
      ...clearReading,
      clarifications: [{ options: ['lobe-chat'], question: 'Which repo?' }],
      confidence: 'medium',
    });

    render(<CreateTaskInlineEntry variant="hero" />);
    fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

    await screen.findByText('taskIntent.reviewStep');
    fireEvent.click(screen.getByText('lobe-chat'));
    fireEvent.click(await screen.findByText('taskIntent.create'));

    // The toast lives in the one place every path funnels through, so the
    // answered path confirms itself exactly like the unanswered one.
    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledTimes(1));
  });

  describe('intent recognition', () => {
    beforeEach(() => {
      editorMarkdownMock.value = 'Write a project plan';
    });

    it('reads the draft on every submit — there is no setting to turn it on', async () => {
      analyzeIntentMock.mockResolvedValue(clearReading);

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await waitFor(() => expect(analyzeIntentMock).toHaveBeenCalledTimes(1));
    });

    it('creates an unambiguous draft straight through, named by the reading', async () => {
      analyzeIntentMock.mockResolvedValue(clearReading);

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
      expect(createTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({
          instruction: 'Write a project plan',
          name: 'Write the Q3 project plan',
        }),
      );
      expect(screen.queryByText('taskIntent.reviewStep')).toBeNull();
    });

    it('holds a draft with an open question and folds the answer into the brief', async () => {
      analyzeIntentMock.mockResolvedValue({
        ...clearReading,
        clarifications: [{ options: ['lobe-chat'], question: 'Which repo?' }],
        confidence: 'medium',
      });

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await screen.findByText('taskIntent.reviewStep');
      expect(createTaskMock).not.toHaveBeenCalled();

      // Answering the last question lands on the confirm step, and the primary
      // button says so — it reads "create task" on no step any more, which is
      // what left users unsure whether pressing it was the end of the flow.
      fireEvent.click(screen.getByText('lobe-chat'));
      fireEvent.click(await screen.findByText('taskIntent.create'));

      await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
      // The answer reaches the task through the rewritten brief, not as a list
      // bolted underneath one written before the answer existed.
      expect(createTaskMock.mock.calls[0][0].instruction).toBe('Write the Q3 plan for lobe-chat.');
      expect(createTaskMock.mock.calls[0][0].name).toBe('Write the Q3 project plan');
    });

    it('runs the second reading only once the answers are all in', async () => {
      analyzeIntentMock.mockResolvedValue({
        ...clearReading,
        clarifications: [
          { options: ['lobe-chat'], question: 'Which repo?' },
          { options: ['PDF'], question: 'Which format?' },
        ],
        confidence: 'medium',
      });

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await screen.findByText('taskIntent.reviewStep');
      // Answering is not what triggers the rewrite — there is no step between
      // the last answer and the task, so pressing generate is.
      fireEvent.click(screen.getByText('lobe-chat'));
      fireEvent.click(await screen.findByText('PDF'));
      expect(synthesizeInstructionMock).not.toHaveBeenCalled();

      fireEvent.click(await screen.findByText('taskIntent.create'));

      await waitFor(() => expect(synthesizeInstructionMock).toHaveBeenCalledTimes(1));
      expect(synthesizeInstructionMock.mock.calls[0][0].answers).toEqual([
        { answer: 'lobe-chat', question: 'Which repo?' },
        { answer: 'PDF', question: 'Which format?' },
      ]);
      // One press: the rewrite and the create, with no page in between.
      await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
    });

    it('creates with the answer a keyboard pick submits in the same keystroke', async () => {
      analyzeIntentMock.mockResolvedValue({
        ...clearReading,
        clarifications: [{ options: ['lobe-chat'], question: 'Which repo?' }],
        confidence: 'medium',
      });

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });
      await screen.findByText('taskIntent.reviewStep');

      // A digit picks the option and, being the last answer, submits at once.
      fireEvent.keyDown(document.body, { key: '1' });

      await waitFor(() => expect(synthesizeInstructionMock).toHaveBeenCalledTimes(1));
      expect(synthesizeInstructionMock.mock.calls[0][0].answers).toEqual([
        { answer: 'lobe-chat', question: 'Which repo?' },
      ]);
    });

    it('creates the draft as typed when the questions are skipped, even after a pick', async () => {
      analyzeIntentMock.mockResolvedValue({
        ...clearReading,
        clarifications: [{ options: ['lobe-chat'], question: 'Which repo?' }],
        confidence: 'medium',
      });

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await screen.findByText('taskIntent.reviewStep');
      fireEvent.click(screen.getByText('lobe-chat'));
      fireEvent.click(screen.getByText('taskIntent.skipQuestions'));

      await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
      // Skipping is declining to narrow the scope: no rewrite, no answers.
      expect(synthesizeInstructionMock).not.toHaveBeenCalled();
      expect(createTaskMock.mock.calls[0][0].instruction).not.toContain('lobe-chat');
    });

    it('names the last step "create", answered or not', async () => {
      analyzeIntentMock.mockResolvedValue({
        ...clearReading,
        clarifications: [{ options: ['lobe-chat'], question: 'Which repo?' }],
        confidence: 'medium',
      });

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      // Whether or not the question gets an answer, pressing it ends with a
      // task — naming it for the machinery behind it described the product's
      // internals rather than what the user gets.
      await screen.findByText('taskIntent.reviewStep');
      expect(screen.getByText('taskIntent.create')).toBeDefined();

      fireEvent.click(screen.getByText('lobe-chat'));

      expect(screen.getByText('taskIntent.create')).toBeDefined();
    });

    it('has no confirmation step between the last answer and the task', async () => {
      analyzeIntentMock.mockResolvedValue({
        ...clearReading,
        clarifications: [{ options: ['lobe-chat'], question: 'Which repo?' }],
        confidence: 'medium',
      });

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await screen.findByText('taskIntent.reviewStep');
      fireEvent.click(screen.getByText('lobe-chat'));

      // No confirm tab, no answers recap, no second instruction editor: the
      // question the user is on is the last thing standing between them and
      // the task.
      expect(screen.queryByText('taskIntent.confirmStep')).toBeNull();
      expect(screen.queryByText('taskIntent.confirmHeading')).toBeNull();
      expect(screen.queryByText('taskIntent.instructionLabel')).toBeNull();
      expect(screen.getByText('taskIntent.create')).toBeDefined();
    });

    it('falls back to appending the answers when the second reading fails', async () => {
      // Same contract as the first reading: an assist, never a gate.
      synthesizeInstructionMock.mockRejectedValue(new Error('offline'));
      analyzeIntentMock.mockResolvedValue({
        ...clearReading,
        clarifications: [{ options: ['lobe-chat'], question: 'Which repo?' }],
        confidence: 'medium',
      });

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await screen.findByText('taskIntent.reviewStep');
      fireEvent.click(screen.getByText('lobe-chat'));
      fireEvent.click(await screen.findByText('taskIntent.create'));

      await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
      expect(createTaskMock.mock.calls[0][0].instruction).toContain(
        '## taskIntent.answersHeading\n- Which repo? lobe-chat',
      );
    });

    it('sends no stale mirror alongside a rewritten brief', async () => {
      // The mirror wins over the markdown when a task is rendered, so shipping
      // the pre-answer draft's document next to a rewritten brief would show
      // the user something the agent never received. Freshly written prose has
      // no mirror to inherit: send none, and let the page rebuild from the
      // markdown that was actually run.
      editorJsonMock.value = {
        root: {
          children: [
            { children: [{ text: 'Write a project plan', type: 'text' }], type: 'paragraph' },
          ],
          type: 'root',
        },
      };
      analyzeIntentMock.mockResolvedValue({
        ...clearReading,
        clarifications: [{ options: ['lobe-chat'], question: 'Which repo?' }],
        confidence: 'medium',
      });

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await screen.findByText('taskIntent.reviewStep');
      fireEvent.click(screen.getByText('lobe-chat'));
      fireEvent.click(await screen.findByText('taskIntent.create'));

      await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
      const { editorData, instruction } = createTaskMock.mock.calls[0][0];

      expect(instruction).toBe('Write the Q3 plan for lobe-chat.');
      expect(editorData).toBeUndefined();
    });

    it('offers the goal handoff only for a request read as a standing goal', async () => {
      analyzeIntentMock.mockResolvedValue({ ...clearReading, kind: 'goal' });

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      fireEvent.click(await screen.findByText('taskIntent.goalCallout.action'));

      expect(createGoalModalMock).toHaveBeenCalledWith(
        expect.objectContaining({ initialTitle: 'Write the Q3 project plan' }),
      );
      expect(createTaskMock).not.toHaveBeenCalled();
    });

    it('still creates the task when the reading itself fails', async () => {
      analyzeIntentMock.mockRejectedValue(new Error('model unavailable'));

      render(<CreateTaskInlineEntry variant="hero" />);
      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
      expect(screen.queryByText('taskIntent.reviewStep')).toBeNull();
    });
  });

  describe('persisted draft across a create', () => {
    const DRAFT_KEY = 'lobehub:task-create-draft:workspace-1:all';

    beforeEach(() => {
      localStorage.clear();
      editorMarkdownMock.value = 'Write a project plan';
      analyzeIntentMock.mockResolvedValue(clearReading);
    });

    it('takes the draft off disk before the create resolves, not after', async () => {
      // Creating the first task flips the list from empty to non-empty, which
      // remounts the composer *during* this await. The new instance hydrates
      // from this key, so a draft still on disk here reappears on screen and
      // the success reset lands on the old, unmounted instance.
      let release: (value: { identifier: string }) => void = () => {};
      createTaskMock.mockReturnValue(
        new Promise<{ identifier: string }>((resolve) => {
          release = resolve;
        }),
      );

      render(<CreateTaskInlineEntry variant="hero" />);
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ markdown: 'Write a project plan' }));

      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();

      release({ identifier: 'task-1' });
      await waitFor(() => expect(localStorage.getItem(DRAFT_KEY)).toBeNull());
    });

    it('puts the draft back when the create fails', async () => {
      createTaskMock.mockRejectedValue(new Error('offline'));

      render(<CreateTaskInlineEntry variant="hero" />);
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ markdown: 'Write a project plan' }));

      fireEvent.keyDown(screen.getByTestId('task-editor'), { key: 'Enter', metaKey: true });

      await waitFor(() => expect(createTaskMock).toHaveBeenCalledTimes(1));
      // Nothing was created, so the work is still the user's: it stays on disk
      // to match the text the composer is still showing.
      await waitFor(() =>
        expect(localStorage.getItem(DRAFT_KEY)).toContain('Write a project plan'),
      );
    });
  });
});
