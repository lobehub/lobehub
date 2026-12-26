import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentProfileStats from './index';

const swr = vi.hoisted(() => ({
  mutate: vi.fn(),
  state: {} as { data?: unknown; error?: unknown; isLoading?: boolean },
}));

vi.mock('./useAgentProfileStats', () => ({
  useAgentProfileStats: () => ({ ...swr.state, mutate: swr.mutate }),
}));

// The grid itself is the chart library's; this suite covers what the page feeds it.
vi.mock('@lobehub/charts', () => ({
  Heatmaps: ({ data }: { data: { count: number }[] }) => (
    <div data-testid="heatmap">{data.filter((cell) => cell.count > 0).length}</div>
  ),
}));

describe('AgentProfileStats', () => {
  beforeEach(() => {
    swr.mutate.mockReset();
    swr.state = {};
  });

  it('shows the lifetime figures and feeds the active days to the heatmap', () => {
    swr.state = {
      data: {
        avgTokens: 48_000,
        daily: [{ date: new Date().toISOString().slice(0, 10), tokens: 1200 }],
        deliveredTasks: 1234,
        medianDurationMs: 125_000,
        totalTokens: 2_540_000,
      },
    };

    render(<AgentProfileStats agentId="agent" />);

    expect(screen.getByText('settingAgent.profile.stats.totalTokens')).toBeInTheDocument();
    expect(screen.getByText('2.5M')).toBeInTheDocument();
    expect(screen.getByText('1,234')).toBeInTheDocument();
    expect(screen.getByText('2m 5s')).toBeInTheDocument();
    expect(screen.getByText('48.0K')).toBeInTheDocument();
    expect(screen.getByTestId('heatmap')).toHaveTextContent('1');
  });

  it('shows dashes for the per-task figures of an agent that never delivered a task', () => {
    swr.state = {
      data: {
        avgTokens: null,
        daily: [],
        deliveredTasks: 0,
        medianDurationMs: null,
        totalTokens: 0,
      },
    };

    render(<AgentProfileStats agentId="agent" />);

    expect(screen.getAllByText('--')).toHaveLength(2);
  });

  it('offers a retry instead of zeros when the first read fails', () => {
    swr.state = { error: new Error('boom') };

    render(<AgentProfileStats agentId="agent" />);

    expect(screen.queryByText('settingAgent.profile.stats.totalTokens')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button'));
    expect(swr.mutate).toHaveBeenCalled();
  });
});
