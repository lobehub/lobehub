import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ContextWindow from './index';
import { TurnContextTrigger } from './turnContextTrigger';

const state = vi.hoisted(() => ({ hasContextWindow: true }));

vi.mock('@/libs/next/dynamic', () => ({ default: () => () => <span>usage</span> }));
vi.mock('./useShowContextWindow', () => ({ useShowContextWindow: () => state.hasContextWindow }));

describe('ContextWindow', () => {
  beforeEach(() => {
    state.hasContextWindow = true;
  });

  // A topic of the Go engine has a trigger for the `/context` panel, a topic of
  // the previous engine has none. The composer shows the same in both.
  it.each([
    ['previous', undefined],
    ['Go', () => {}],
  ])('shows the usage in a topic of the %s engine', (_, open) => {
    render(
      <TurnContextTrigger value={open}>
        <ContextWindow />
      </TurnContextTrigger>,
    );

    expect(screen.getByText('usage')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows nothing for a model without a known context window', () => {
    state.hasContextWindow = false;
    const { container } = render(
      <TurnContextTrigger value={() => {}}>
        <ContextWindow />
      </TurnContextTrigger>,
    );

    expect(container.innerHTML).toBe('');
  });
});
