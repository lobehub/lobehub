import type { TaskCredentialAllowanceView } from '@lobechat/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import TaskCredentialConfig from './TaskCredentialConfig';

const fixture = vi.hoisted(() => ({
  allowance: undefined as TaskCredentialAllowanceView | undefined,
  mutate: vi.fn(),
  set: vi.fn(),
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
vi.mock('@/store/task/selectors', () => ({
  taskDetailSelectors: {
    activeTaskAgentId: (s: typeof fixture.task) => s.agentId,
    activeTaskAssigneeUserId: (s: typeof fixture.task) => s.userId,
    activeTaskAutomationMode: (s: typeof fixture.task) => s.automationMode,
    activeTaskId: (s: typeof fixture.task) => s.id,
    activeTaskInstruction: (s: typeof fixture.task) => s.instruction,
  },
}));
vi.mock('@/libs/swr', () => ({
  useClientDataSWR: (key: unknown) => ({
    data: key ? fixture.allowance : undefined,
    mutate: fixture.mutate,
  }),
}));
vi.mock('@/hooks/useScopedCreds', () => ({
  useCredsForContext: () => ({
    data: [
      { key: 'DC_CLI_TOKEN', name: 'DC' },
      { key: 'GITHUB_TOKEN', name: 'GitHub' },
    ],
  }),
}));
vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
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

  it('says why the keys stopped and offers to confirm them again', async () => {
    fixture.allowance = { canEdit: true, keys: ['DC_CLI_TOKEN'], status: 'instructionChanged' };
    render(<TaskCredentialConfig />);
    fireEvent.click(screen.getByText('taskDetail.credentials.status.instructionChanged'));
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
