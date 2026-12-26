/**
 * @vitest-environment happy-dom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import Thinking from './index';

vi.mock('@/features/Conversation/Markdown', () => ({
  default: ({ children }: { children?: ReactNode }) => <article>{children}</article>,
}));

afterEach(cleanup);

const REASONING = '先看 P2WSH 的结构。公钥藏在 witness script 里。所以在花费之前';

const trigger = () => screen.getByRole('button', { expanded: undefined });
const isExpanded = () => trigger().getAttribute('aria-expanded') === 'true';

describe('Thinking', () => {
  it('stays collapsed when reasoning starts streaming', () => {
    render(<Thinking thinking content={REASONING} />);

    expect(isExpanded()).toBe(false);
  });

  it('keeps the reader-opened panel open when reasoning finishes', () => {
    const { rerender } = render(<Thinking thinking content={REASONING} />);

    fireEvent.click(trigger());
    expect(isExpanded()).toBe(true);

    rerender(<Thinking content={REASONING} thinking={false} />);
    expect(isExpanded()).toBe(true);
  });

  it('keeps a collapsed panel collapsed when reasoning finishes', () => {
    const { rerender } = render(<Thinking thinking content={REASONING} />);

    rerender(<Thinking content={REASONING} thinking={false} />);
    expect(isExpanded()).toBe(false);
  });

  it('shows the latest finished sentence in the title while thinking', () => {
    const { rerender } = render(<Thinking showLatestLine thinking content={REASONING} />);

    expect(screen.getByText('公钥藏在 witness script 里。')).toBeTruthy();

    rerender(<Thinking showLatestLine content={REASONING} thinking={false} />);
    expect(screen.queryByText('公钥藏在 witness script 里。')).toBeNull();
  });

  it('leaves the latest sentence out unless asked for', () => {
    render(<Thinking thinking content={REASONING} />);

    expect(screen.queryByText('公钥藏在 witness script 里。')).toBeNull();
  });
});
