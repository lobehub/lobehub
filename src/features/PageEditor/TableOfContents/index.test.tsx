import { act, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TableOfContents from './index';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@lobehub/ui', () => ({
  Icon: () => null,
  Input: ({
    allowClear: _allowClear,
    prefix: _prefix,
    variant: _variant,
    size: _size,
    ...rest
  }: any) => <input {...rest} />,
}));

// Records the panel's motion targets and renders a plain div, so the panel
// still unmounts as soon as it collapses.
const panelMotion = vi.hoisted(() => ({
  exit: undefined as unknown,
  initial: undefined as unknown,
}));

vi.mock('motion/react-m', () => ({
  div: ({ animate: _animate, children, exit, initial, transition: _transition, ...rest }: any) => {
    panelMotion.exit = exit;
    panelMotion.initial = initial;
    return <div {...rest}>{children}</div>;
  },
}));

interface Heading {
  depth: number;
  key: string;
  title: string;
}

// The editor's TOC service, reduced to what the outline reads: its headings,
// the active one and the jump.
const toc = vi.hoisted(() => {
  let listeners = new Set<() => void>();
  const state = { activeKey: null as null | string, items: [] as Heading[] };
  return {
    emit: () => listeners.forEach((listener) => listener()),
    jumpTo: undefined as unknown as ReturnType<typeof vi.fn>,
    reset: () => {
      listeners = new Set();
      state.activeKey = null;
      state.items = [];
    },
    state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    useToc: undefined as unknown as (options: unknown) => unknown,
  };
});

vi.mock('@lobehub/editor', () => ({
  flattenTocTree: (items: Heading[]) => items,
  useToc: (options: unknown) => toc.useToc(options),
}));

const setOutline = (titles: string[], activeIndex = 0) => {
  act(() => {
    toc.state.items = titles.map((title, index) => ({
      depth: index === 0 ? 1 : 2,
      key: `h-${title}`,
      title,
    }));
    toc.state.activeKey = toc.state.items[activeIndex]?.key ?? null;
    toc.emit();
  });
};

const setActive = (index: number) => {
  act(() => {
    toc.state.activeKey = toc.state.items[index].key;
    toc.emit();
  });
};

const sections = (count: number) => Array.from({ length: count }, (_, i) => `Section ${i + 1}`);

const setup = (onVisibleChange?: (visible: boolean) => void) => {
  const pane = document.createElement('div');
  document.body.append(pane);
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 2000 });
  Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 500 });
  toc.state.items = ['Intro', 'Usage', 'FAQ'].map((title, index) => ({
    depth: index === 0 ? 1 : 2,
    key: `h-${title}`,
    title,
  }));
  toc.state.activeKey = 'h-Intro';

  const view = render(
    <TableOfContents
      editor={{} as any}
      scrollRef={{ current: pane }}
      onVisibleChange={onVisibleChange}
    />,
  );
  return { pane, view };
};

const activeText = () =>
  screen.getAllByRole('link').find((el) => el.getAttribute('aria-current'))?.textContent;
const railLines = () => document.querySelectorAll('[data-toc-line]');

describe('TableOfContents', () => {
  beforeEach(() => {
    toc.reset();
    toc.jumpTo = vi.fn();
    toc.useToc = function useTocMock() {
      const snapshot = useSyncExternalStore(
        toc.subscribe,
        () => `${toc.state.activeKey}|${toc.state.items.length}|${toc.state.items[0]?.key}`,
      );
      void snapshot;
      return {
        activeKey: toc.state.activeKey,
        items: toc.state.items,
        jumpTo: toc.jumpTo,
        service: { jumpTo: toc.jumpTo },
      };
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('renders nothing until the editor exists', () => {
    const { container } = render(<TableOfContents scrollRef={{ current: null }} />);
    expect(container.innerHTML).toBe('');
  });

  it('expands on keyboard focus and collapses when focus leaves', () => {
    setup();

    expect(screen.queryAllByRole('link')).toHaveLength(0);

    fireEvent.focus(screen.getByRole('button'));
    expect(screen.getAllByRole('link').map((el) => el.textContent)).toEqual([
      'Intro',
      'Usage',
      'FAQ',
    ]);

    fireEvent.blur(screen.getByRole('button'), { relatedTarget: document.body });
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('follows the active heading the editor reports', () => {
    setup();
    fireEvent.focus(screen.getByRole('button'));
    expect(activeText()).toBe('Intro');

    setActive(1);
    expect(activeText()).toBe('Usage');
  });

  it('jumps through the editor, so a heading a virtualized body has not mounted is reachable', () => {
    const { pane } = setup();
    fireEvent.focus(screen.getByRole('button'));

    fireEvent.click(screen.getByRole('link', { name: 'FAQ' }));

    expect(toc.jumpTo).toHaveBeenCalledWith('h-FAQ', {
      behavior: 'smooth',
      container: pane,
      offsetTop: 24,
    });
  });

  it('keeps a clicked heading active until the user scrolls on their own', () => {
    const { pane } = setup();
    fireEvent.focus(screen.getByRole('button'));

    fireEvent.click(screen.getByRole('link', { name: 'FAQ' }));
    expect(activeText()).toBe('FAQ');

    fireEvent.pointerDown(pane);
    expect(activeText()).toBe('Intro');
  });

  it('marks the last heading active once the pane is scrolled to the bottom', () => {
    const { pane } = setup();
    fireEvent.focus(screen.getByRole('button'));

    pane.scrollTop = 1500;
    fireEvent.scroll(pane);

    expect(activeText()).toBe('FAQ');
  });

  it('jumps without animation when reduced motion is preferred', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
    }));
    setup();

    fireEvent.focus(screen.getByRole('button'));
    fireEvent.click(screen.getByRole('link', { name: 'FAQ' }));

    expect(toc.jumpTo).toHaveBeenCalledWith('h-FAQ', expect.objectContaining({ behavior: 'auto' }));
  });

  it('grows the panel out of the rail and folds it back', () => {
    setup();

    fireEvent.focus(screen.getByRole('button'));

    expect(panelMotion.initial).toMatchObject({ opacity: 0, scale: 0.9 });
    expect(panelMotion.exit).toMatchObject({ opacity: 0, pointerEvents: 'none', scale: 0.9 });
  });

  it('fades the panel without scaling when reduced motion is preferred', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
    }));
    setup();

    fireEvent.focus(screen.getByRole('button'));

    expect(panelMotion.initial).toMatchObject({ opacity: 0, scale: 1 });
    expect(panelMotion.exit).toMatchObject({ opacity: 0, scale: 1 });
  });

  it('draws one line per heading for a short outline, without search or counter', () => {
    setup();
    setOutline(sections(25), 3);

    expect(railLines()).toHaveLength(25);
    fireEvent.focus(screen.getByRole('button'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText('4 / 25')).toBeNull();
  });

  // A 360-heading page drew a 4,300px rail, cut off above and below the pane.
  it('draws a window around the active heading for a long outline', () => {
    setup();
    setOutline(sections(360), 172);

    const lines = railLines();
    expect(lines).toHaveLength(13);
    // The active line sits in the middle of the window.
    expect(lines[6].className).not.toBe(lines[5].className);
    expect(screen.getByText('173')).toBeTruthy();
    expect(screen.getByText('360')).toBeTruthy();

    setActive(359);
    expect(railLines()).toHaveLength(13);
    expect(screen.getAllByText('360')).toHaveLength(2);
  });

  it('opens a long outline with its count and a search that narrows the list', () => {
    setup();
    setOutline(sections(360), 172);
    fireEvent.focus(screen.getByRole('button'));

    expect(screen.getByText('173 / 360')).toBeTruthy();
    expect(activeText()).toBe('Section 173');

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'section 35' } });
    expect(screen.getAllByRole('link').map((el) => el.textContent)).toEqual([
      'Section 35',
      'Section 350',
      'Section 351',
      'Section 352',
      'Section 353',
      'Section 354',
      'Section 355',
      'Section 356',
      'Section 357',
      'Section 358',
      'Section 359',
    ]);

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(toc.jumpTo).toHaveBeenCalledWith('h-Section 35', expect.anything());

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'nothing like this' } });
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.getByText('pageEditor.toc.noMatch')).toBeTruthy();
  });

  it('keeps the panel open while its search has focus and the pointer leaves', () => {
    setup();
    setOutline(sections(40));
    const nav = screen.getByRole('navigation');
    fireEvent.mouseEnter(nav);

    const search = screen.getByRole('textbox');
    search.focus();
    fireEvent.mouseLeave(nav);

    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  // The editor reserves room for the rail only while it is shown, so wide
  // tables stop short of it instead of running underneath.
  it('reports whether the rail is shown', () => {
    const onVisibleChange = vi.fn();
    const { view } = setup(onVisibleChange);
    expect(onVisibleChange).toHaveBeenLastCalledWith(true);

    setOutline(['Only one heading']);
    expect(onVisibleChange).toHaveBeenLastCalledWith(false);

    setOutline(['Intro', 'Usage']);
    expect(onVisibleChange).toHaveBeenLastCalledWith(true);

    view.unmount();
    expect(onVisibleChange).toHaveBeenLastCalledWith(false);
  });
});
