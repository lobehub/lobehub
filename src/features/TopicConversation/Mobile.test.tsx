/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import MobileTopicRedirect from './Mobile';

const mocks = vi.hoisted(() => ({
  location: { hash: '', pathname: '/topic', search: '?agent=agent-a' },
  params: {} as { topicId?: string },
}));

vi.mock('react-router', () => ({
  Navigate: ({ to }: { to: unknown }) => <div data-testid="navigate">{JSON.stringify(to)}</div>,
  useLocation: () => mocks.location,
  useParams: () => mocks.params,
}));
vi.mock('./useTopicOwner', () => ({
  useTopicOwner: () => ({
    error: undefined,
    missing: false,
    owner: undefined,
    revalidate: vi.fn(),
  }),
}));

describe('MobileTopicRedirect', () => {
  beforeEach(() => {
    mocks.location = { hash: '', pathname: '/topic', search: '?agent=agent-a' };
    mocks.params = {};
  });

  /** @example A desktop Home send's draft link, opened on a phone. */
  it("opens a draft's agent chat", () => {
    render(<MobileTopicRedirect />);

    expect(JSON.parse(screen.getByTestId('navigate').textContent!)).toEqual({
      hash: '',
      pathname: '../agent/agent-a',
    });
  });

  it('leaves a bare /topic', () => {
    mocks.location = { hash: '', pathname: '/topic', search: '' };

    render(<MobileTopicRedirect />);

    expect(JSON.parse(screen.getByTestId('navigate').textContent!)).toBe('..');
  });
});
