import type { TaskCredentialAllowanceView } from '@lobechat/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import TaskCredentialConfig from './TaskCredentialConfig';

const fixture = vi.hoisted(() => ({
  allowance: undefined as TaskCredentialAllowanceView | undefined,
  mutate: vi.fn(),
  personal: vi.fn(),
  set: vi.fn(),
  workspaceId: null as string | null,
  task: {
    agentId: 'agt_ops',
    automationMode: 'schedule' as string | null,
    id: 'T-1',
    instruction: 'Analyse new payments',
    userId: 'lead',
  },
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/store/task', () => ({
  useTaskStore: <T,>(selector: (state: typeof fixture.task) => T) => selector(fixture.task),
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => fixture.workspaceId,
}));
vi.mock('@/store/task/selectors', () => ({
  taskActivitySelectors: { activeTaskFeedbackKey: () => '[]' },
  taskDetailSelectors: {
    activeTaskAgentId: (s: typeof fixture.task) => s.agentId,
    activeTaskAssigneeUserId: (s: typeof fixture.task) => s.userId,
    activeTaskAutomationMode: (s: typeof fixture.task) => s.automationMode,
    activeTaskDescription: () => undefined,
    activeTaskId: (s: typeof fixture.task) => s.id,
    activeTaskInstruction: (s: typeof fixture.task) => s.instruction,
    activeTaskName: () => undefined,
  },
}));
vi.mock('@/libs/swr', () => ({
  useClientDataSWR: (key: unknown) => ({
    data: key ? fixture.allowance : undefined,
    mutate: fixture.mutate,
  }),
}));
vi.mock('@/hooks/useScopedCreds', () => ({
  usePersonalCreds: (enabled: boolean) => {
    fixture.personal(enabled);
    return { data: enabled ? [{ key: 'DC_CLI_TOKEN' }, { key: 'MY_PRIVATE_KEY' }] : undefined };
  },
  useCredsForContext: () => ({
    data: [
      { key: 'DC_CLI_TOKEN', name: 'DC' },
      { key: 'GITHUB_TOKEN', name: 'GitHub' },
    ],
  }),
}));
vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    workspaceId: null as string | null,
    task: {
      getCredentialAllowance: { query: vi.fn() },
      setCredentialAllowance: { mutate: fixture.set },
    },
  },
}));

describe('TaskCredentialConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.task.automationMode = 'schedule';
    fixture.workspaceId = null;
    fixture.allowance = { canEdit: true, keys: [] };
    fixture.set.mockResolvedValue({ success: true });
  });

  it('stays out of the rail for a Task that never runs on its own', () => {
    fixture.task.automationMode = null;
    const { container } = render(<TaskCredentialConfig />);
    expect(container).toBeEmptyDOMElement();
  });

  it('lets the responsible person pick keys from their saved credentials', async () => {
    render(<TaskCredentialConfig />);
    fireEvent.click(screen.getByText('taskDetail.credentials.empty'));
    fireEvent.click(await screen.findByText('DC_CLI_TOKEN'));
    fireEvent.click(screen.getByText('taskDetail.credentials.save'));

    await waitFor(() =>
      expect(fixture.set).toHaveBeenCalledWith({ id: 'T-1', keys: ['DC_CLI_TOKEN'] }),
    );
    expect(fixture.mutate).toHaveBeenCalled();
  });

  it("offers the caller's own unshared keys in a workspace, whose list leaves them out", async () => {
    fixture.workspaceId = 'ws_1';
    render(<TaskCredentialConfig />);
    expect(fixture.personal).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByText('taskDetail.credentials.empty'));
    fireEvent.click(await screen.findByText('MY_PRIVATE_KEY'));
    expect(screen.getAllByText('DC_CLI_TOKEN')).toHaveLength(1);
    fireEvent.click(screen.getByText('taskDetail.credentials.save'));
    await waitFor(() =>
      expect(fixture.set).toHaveBeenCalledWith({ id: 'T-1', keys: ['MY_PRIVATE_KEY'] }),
    );
  });

  it('says why the keys stopped and offers to confirm them again', async () => {
    fixture.allowance = { canEdit: true, keys: ['DC_CLI_TOKEN'], status: 'contentChanged' };
    render(<TaskCredentialConfig />);
    fireEvent.click(screen.getByText('taskDetail.credentials.status.contentChanged'));
    fireEvent.click(await screen.findByText('taskDetail.credentials.confirm'));

    await waitFor(() =>
      expect(fixture.set).toHaveBeenCalledWith({ id: 'T-1', keys: ['DC_CLI_TOKEN'] }),
    );
  });

  it('shows others the allowed keys read-only, and nothing when none are allowed', () => {
    fixture.allowance = { canEdit: false, keys: ['DC_CLI_TOKEN'], status: 'active' };
    const first = render(<TaskCredentialConfig />);
    fireEvent.click(screen.getByText('DC_CLI_TOKEN'));
    expect(screen.queryByText('taskDetail.credentials.save')).toBeNull();
    first.unmount();

    fixture.allowance = { canEdit: false, keys: [] };
    expect(render(<TaskCredentialConfig />).container).toBeEmptyDOMElement();
  });
});
