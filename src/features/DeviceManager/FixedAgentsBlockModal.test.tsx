/**
 * @vitest-environment happy-dom
 */
import type { DeviceFixedAgentBindingItem } from '@lobechat/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type FixedAgentBindings, FixedAgentsBlockBody } from './FixedAgentsBlockModal';

const state = vi.hoisted(() => ({
  close: vi.fn(),
  navigate: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    toast: { ...(actual.toast as object), error: state.toastError },
    useModalContext: () => ({ close: state.close }),
  };
});
vi.mock('@/components/AgentAvatar', () => ({ default: () => null }));
vi.mock('@/components/PrivateLockIcon', () => ({ default: () => null }));
vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => state.navigate,
}));
vi.mock('@/store/user', () => ({
  useUserStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/user/selectors', () => ({
  userProfileSelectors: { userId: () => 'me' },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number; name?: string }) =>
      options?.name ? `${key}:${options.name}` : key,
  }),
}));

const agent = (
  id: string,
  overrides: Partial<DeviceFixedAgentBindingItem> = {},
): DeviceFixedAgentBindingItem => ({
  avatar: null,
  backgroundColor: null,
  canUnbind: true,
  creator: { avatar: null, fullName: null, userId: 'me', username: null },
  id,
  name: null,
  title: id,
  visibility: 'public',
  ...overrides,
});

const teammate = { avatar: null, fullName: 'Ada', userId: 'ada', username: 'ada' };

const renderBody = (
  bindings: FixedAgentBindings,
  {
    fetchBindings = vi.fn(async () => ({ agents: [], hiddenCount: 0 })),
    unbind = vi.fn(async () => {}),
  }: {
    fetchBindings?: () => Promise<FixedAgentBindings>;
    unbind?: (agentId: string) => Promise<void>;
  } = {},
) => {
  const onContinue = vi.fn();
  render(
    <FixedAgentsBlockBody
      bindings={bindings}
      continueText={'Remove device'}
      fetchBindings={fetchBindings}
      unbind={unbind}
      onContinue={onContinue}
    />,
  );
  return { fetchBindings, onContinue, unbind };
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('FixedAgentsBlockBody', () => {
  it('names each creator and offers unbind only where the caller may write the policy', () => {
    renderBody({
      agents: [
        agent('mine'),
        agent('theirs', { canUnbind: false, creator: teammate, title: 'Theirs' }),
      ],
      hiddenCount: 0,
    });

    expect(screen.getByText('devices.fixedAgents.createdByYou')).toBeTruthy();
    expect(screen.getByText('devices.fixedAgents.createdBy:Ada')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'devices.fixedAgents.unbind' })).toHaveLength(1);
    // A single unbindable agent needs no "unbind all".
    expect(screen.queryByRole('button', { name: 'devices.fixedAgents.unbindAll' })).toBeNull();
  });

  it('unbinds one agent, re-reads the bindings and turns into the continue step once clear', async () => {
    const { fetchBindings, onContinue, unbind } = renderBody({
      agents: [agent('a1')],
      hiddenCount: 0,
    });

    fireEvent.click(screen.getByRole('button', { name: 'devices.fixedAgents.unbind' }));

    await waitFor(() => expect(screen.getByText('devices.fixedAgents.cleared')).toBeTruthy());
    expect(unbind).toHaveBeenCalledWith('a1');
    expect(fetchBindings).toHaveBeenCalledTimes(1);
    // The unbind button sits on a clickable row; it must not also open the agent.
    expect(state.navigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove device' }));
    expect(state.close).toHaveBeenCalled();
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('unbinds every agent the caller may edit and keeps the rest listed', async () => {
    const fetchBindings = vi.fn(async () => ({
      agents: [agent('theirs', { canUnbind: false, creator: teammate })],
      hiddenCount: 0,
    }));
    const { unbind } = renderBody(
      {
        agents: [
          agent('a1'),
          agent('a2'),
          agent('theirs', { canUnbind: false, creator: teammate }),
        ],
        hiddenCount: 0,
      },
      { fetchBindings },
    );

    fireEvent.click(screen.getByRole('button', { name: 'devices.fixedAgents.unbindAll' }));

    await waitFor(() => expect(screen.queryByText('a1')).toBeNull());
    expect(unbind).toHaveBeenCalledTimes(2);
    expect(unbind).toHaveBeenNthCalledWith(1, 'a1');
    expect(unbind).toHaveBeenNthCalledWith(2, 'a2');
    expect(screen.getByText('theirs')).toBeTruthy();
    expect(screen.queryByText('devices.fixedAgents.cleared')).toBeNull();
    expect(state.toastError).not.toHaveBeenCalled();
  });

  it('reports a failure when the server still lists the agent after an accepted write', async () => {
    // e.g. the policy key was dropped because the caller lost owner rights meanwhile
    const still = { agents: [agent('a1')], hiddenCount: 0 };
    renderBody(still, { fetchBindings: vi.fn(async () => still) });

    fireEvent.click(screen.getByRole('button', { name: 'devices.fixedAgents.unbind' }));

    await waitFor(() => expect(state.toastError).toHaveBeenCalledTimes(1));
    expect(screen.getByText('a1')).toBeTruthy();
  });

  it('reports a failed write and keeps the agent listed', async () => {
    const still = { agents: [agent('a1')], hiddenCount: 0 };
    renderBody(still, {
      fetchBindings: vi.fn(async () => still),
      unbind: vi.fn(async () => {
        throw new Error('locked');
      }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'devices.fixedAgents.unbind' }));

    await waitFor(() => expect(state.toastError).toHaveBeenCalledTimes(1));
    expect(screen.getByText('a1')).toBeTruthy();
  });

  it('opens the agent when its row is clicked', () => {
    renderBody({ agents: [agent('a1', { canUnbind: false, creator: teammate })], hiddenCount: 0 });

    fireEvent.click(screen.getByText('a1'));

    expect(state.close).toHaveBeenCalled();
    expect(state.navigate).toHaveBeenCalledWith('/agent/a1');
  });
});
