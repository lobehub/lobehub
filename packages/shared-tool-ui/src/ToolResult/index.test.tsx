/**
 * @vitest-environment happy-dom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ArrowRight } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ToolResult, ToolResultFields, ToolResultList, ToolResultRow, ToolResultSteps } from '.';

afterEach(cleanup);

describe('ToolResult', () => {
  it('drops fields without a value, and the section when none is left', () => {
    const { container, rerender } = render(
      <ToolResult>
        <ToolResultFields
          items={[
            { label: 'Model', value: 'gpt' },
            { label: 'Tags', value: false },
            { label: 'Name', value: '' },
          ]}
        />
      </ToolResult>,
    );
    expect(container.textContent).toBe('Modelgpt');

    rerender(
      <ToolResult>
        <ToolResultFields items={[{ label: 'Model' }]} />
      </ToolResult>,
    );
    expect(container.firstElementChild?.children).toHaveLength(0);
  });

  it('keeps a zero as a value', () => {
    render(<ToolResultFields items={[{ label: 'Rows', value: 0 }]} />);
    expect(screen.getByText('0')).toBeTruthy();
  });

  it('opens a row by mouse and by keyboard, but not from a control inside it', () => {
    const onClick = vi.fn();
    render(
      <ToolResultList>
        <ToolResultRow actions={<button>folder</button>} title="a.ts" onClick={onClick} />
        <ToolResultRow title="plain" />
      </ToolResultList>,
    );

    const row = screen.getByText('a.ts').closest('[role=button]')!;
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(screen.getByText('folder'), { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(2);
    expect(screen.getByText('plain').closest('[role=button]')).toBeNull();
  });

  it('does not trigger the row from a control inside it', () => {
    const onClick = vi.fn();
    render(<ToolResultRow actions={<button>folder</button>} title="a.ts" onClick={onClick} />);

    fireEvent.click(screen.getByText('folder'));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('opens from the mark at its end too', () => {
    const onClick = vi.fn();
    const { container } = render(
      <ToolResultRow title="Goal" trailingIcon={ArrowRight} onClick={onClick} />,
    );
    fireEvent.click(container.querySelector('svg')!);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('links to an address, in a new tab', () => {
    render(<ToolResultRow linkProps={{ href: 'https://example.com/a' }} title="a" />);

    const link = screen.getByText('a').closest('a')!;
    expect(link.getAttribute('href')).toBe('https://example.com/a');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('shows why an item failed instead of what it is', () => {
    render(<ToolResultRow description="an issue" error="already running" title="T-1" />);

    expect(screen.getByText('already running')).toBeTruthy();
    expect(screen.queryByText('an issue')).toBeNull();
  });

  it('unfolds a row to its detail and back', () => {
    render(<ToolResultRow detail={<p>more</p>} title="T-1" />);
    const row = screen.getByRole('button');

    expect(screen.queryByText('more')).toBeNull();
    fireEvent.click(row);
    expect(screen.getByText('more')).toBeTruthy();
    expect(row.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(screen.queryByText('more')).toBeNull();
  });

  it('shows every step with its state', () => {
    const { container } = render(
      <ToolResultSteps
        items={[
          { status: 'completed', text: 'read' },
          { status: 'processing', text: 'write' },
          { status: 'todo', text: 'test' },
        ]}
      />,
    );
    expect([...container.querySelectorAll('[data-status]')].map((e) => e.textContent)).toEqual([
      'read',
      'write',
      'test',
    ]);
  });

  it('opens a long plan at the current step, one step before it in view', () => {
    const offset = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return [...(this.parentElement?.children ?? [])].indexOf(this) * 30;
    });
    const items = (current: number) =>
      Array.from({ length: 20 }, (_, i) => ({
        status: (['completed', 'processing', 'todo'] as const)[Math.sign(i - current) + 1],
        text: `step ${i}`,
      }));

    const { container, rerender } = render(<ToolResultSteps items={items(11)} />);
    const scroller = container.querySelector<HTMLElement>('[data-orientation]')!;
    expect(scroller.scrollTop).toBe(300);

    // The reader scrolled away: only a new current step moves the list again.
    scroller.scrollTop = 0;
    rerender(<ToolResultSteps items={items(11)} />);
    expect(scroller.scrollTop).toBe(0);
    rerender(<ToolResultSteps items={items(12)} />);
    expect(scroller.scrollTop).toBe(330);

    offset.mockRestore();
  });
});
