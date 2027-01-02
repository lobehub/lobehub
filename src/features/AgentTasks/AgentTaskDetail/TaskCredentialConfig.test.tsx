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
  useCredsForContext: () => ({
    data: [
      { key: 'DC_CLI_TOKEN', name: 'DC', type: 'kv-env' },
      { key: 'GITHUB_TOKEN', name: 'GitHub', type: 'oauth' },
      {
        key: 'develop-center-cli-token-x7k2m9',
        name: 'Develop Center CLI Token',
        type: 'kv-env',
      },
      { key: 'cert-file-a1b2c3', name: 'Cert', type: 'file' },
      { key: 'my-github-d4e5f6', name: 'My GitHub', type: 'oauth' },
      { key: 'SHARED_TOKEN', name: 'Shared', ownerType: 'user', type: 'kv-env' },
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

  it('names a credential saved by hand and saves its derived key', async () => {
    render(<TaskCredentialConfig />);
    fireEvent.click(screen.getByText('taskDetail.credentials.empty'));
    fireEvent.click(await screen.findByText('Develop Center CLI Token'));
    fireEvent.click(screen.getByText('taskDetail.credentials.save'));
    await waitFor(() =>
      expect(fixture.set).toHaveBeenCalledWith({
        id: 'T-1',
        keys: ['develop-center-cli-token-x7k2m9'],
      }),
    );
  });

  it('leaves out credentials no run could get', async () => {
    render(<TaskCredentialConfig />);
    fireEvent.click(screen.getByText('taskDetail.credentials.empty'));
    await screen.findByText('DC_CLI_TOKEN');
    for (const key of ['cert-file-a1b2c3', 'SHARED_TOKEN', 'my-github-d4e5f6'])
      expect(screen.queryByText(key)).toBeNull();
    expect(screen.getByText('GITHUB_TOKEN')).toBeTruthy();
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
