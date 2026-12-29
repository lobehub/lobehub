/**
 * @vitest-environment happy-dom
 */
import type { TaskDetailActivity } from '@lobechat/types';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import TopicCard from './TopicCard';

interface CapturedMenuItem {
  children?: CapturedMenuItem[];
  disabled?: boolean;
  key?: string;
  label?: ReactNode;
  type?: string;
}

const captured = vi.hoisted(() => ({ items: [] as CapturedMenuItem[] }));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('~base-ui-stubs')).baseUiStubs,
  DropdownMenu: ({ children, items }: { children?: ReactNode; items?: CapturedMenuItem[] }) => {
    captured.items = items ?? [];
    return <>{children}</>;
  },
}));

vi.mock('@/store/task', () => ({
  useTaskStore: (selector: (state: any) => unknown) =>
    selector({
      activeTaskId: 'T-1',
      addComment: vi.fn(),
      cancelTopic: vi.fn(),
      openTopicDrawer: vi.fn(),
      taskDetailMap: {},
    }),
}));

vi.mock('@/hooks/useActivityTime', () => ({
  useActivityTime: () => ({ text: '4m ago', title: '4m ago' }),
}));

// None of these render for this activity; they are stubbed only to keep the
// reply editor's upload stack and the verify feature out of the module graph.
vi.mock('./RunReplyEditor', () => ({ default: () => null }));
vi.mock('./RunVerifyDetail', () => ({ default: () => null }));
vi.mock('./RunVerifyTag', () => ({ default: () => null }));

// The follow-up's own behaviour lives in useRunFollowUp.test.ts; this file only
// covers the card's wiring to it.
vi.mock('./useRunFollowUp', () => ({
  resolveRunAgentId: () => 'agt_1',
  useRunFollowUp: () => ({ canFollowUp: true, submitting: false, submitFollowUp: vi.fn() }),
}));

vi.mock('@/features/AgentProfileCard/AgentProfilePopup', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const activity = {
  content: 'See [primes.py](https://example.com/primes.py) for the script.',
  id: 'run-1',
  operationId: 'op-1',
  status: 'success',
  time: new Date('2026-08-13T00:00:00.000Z').toISOString(),
  title: 'Run title',
  topicId: 'topic-1',
  type: 'topic',
} as unknown as TaskDetailActivity;

describe('TopicCard', () => {
  afterEach(() => {
    captured.items = [];
    vi.unstubAllGlobals();
  });

  it('leaves links in the run output clickable', async () => {
    render(<TopicCard activity={activity} />);

    const link = screen.getByRole('link', { name: 'primes.py' });

    // The run body used to carry `pointer-events: none` so that clicks fell
    // through to the card behind it. user-event refuses to click through that
    // rule, which is exactly what a reader hit: a link that ignores the mouse.
    await expect(userEvent.click(link)).resolves.not.toThrow();
  });

  it('offers the follow-up affordance when the hook allows answering the run', () => {
    render(<TopicCard activity={activity} />);

    expect(screen.getByRole('button', { name: 'taskDetail.runFollowUp' })).toBeInTheDocument();
  });

  it('groups copy actions into a Copy submenu on desktop and keeps them flat on mobile', () => {
    render(<TopicCard activity={activity} />);

    const copyMenu = captured.items.find((item) => item.key === 'copy');
    expect(copyMenu).toMatchObject({ disabled: false, key: 'copy', label: 'copy' });
    expect(copyMenu?.children).toMatchObject([
      { disabled: false, key: 'copyTopicId', label: 'Topic ID' },
      { disabled: false, key: 'copyOperationId', label: 'Operation ID' },
    ]);

    vi.stubGlobal('__MOBILE__', true);
    render(<TopicCard activity={activity} />);

    expect(captured.items.find((item) => item.key === 'copy')).toBeUndefined();
    expect(captured.items.find((item) => item.key === 'copyTopicId')).toMatchObject({
      label: 'Copy Topic ID',
    });
    expect(captured.items.find((item) => item.key === 'copyOperationId')).toMatchObject({
      label: 'Copy Operation ID',
    });
  });
});
