/**
 * @vitest-environment happy-dom
 */
import { type IEditor, moment } from '@lobehub/editor';
import { useEditor } from '@lobehub/editor/react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { memo, useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import InternalEditor from './InternalEditor';
import { type InternalEditorProps } from './InternalEditor';

vi.mock('./registerBlockDecoratorCaretGuard', () => ({
  registerBlockDecoratorCaretGuard: vi.fn(() => vi.fn()),
}));

// Suppress console.warn for expected errors in tests
const originalWarn = console.warn;
beforeEach(() => {
  console.warn = vi.fn();
});

afterEach(() => {
  console.warn = originalWarn;
  cleanup();
});

interface TestWrapperProps extends Omit<InternalEditorProps, 'editor'> {
  onEditorReady?: (editor: IEditor) => void;
}

/** A real editor from useEditor with no toolbar plugins. */
const MinimalTestWrapper = memo<TestWrapperProps>(({ onEditorReady, plugins, ...props }) => {
  const editor = useEditor();
  const readyRef = useRef(false);

  useEffect(() => {
    if (editor && !readyRef.current) {
      readyRef.current = true;
      onEditorReady?.(editor);
    }
  }, [editor, onEditorReady]);

  if (!editor) return null;

  return <InternalEditor editor={editor} plugins={plugins || []} {...props} />;
});

MinimalTestWrapper.displayName = 'MinimalTestWrapper';

describe('InternalEditor (virtualized)', () => {
  describe('virtualized surface', () => {
    const body = (lines: string[]) =>
      JSON.stringify({
        root: {
          children: lines.map((text) => ({
            children: [
              { detail: 0, format: 0, mode: 'normal', style: '', text, type: 'text', version: 1 },
            ],
            direction: null,
            format: '',
            indent: 0,
            textFormat: 0,
            textStyle: '',
            type: 'paragraph',
            version: 1,
          })),
          direction: null,
          format: '',
          indent: 0,
          type: 'root',
          version: 1,
        },
      });

    it('renders the virtualized surface in place of the standard one', async () => {
      const { container } = render(<MinimalTestWrapper virtualized={{}} />);

      await act(async () => {
        await moment();
      });

      expect(container.querySelector('[data-virtual-editor]')).not.toBeNull();
      expect(container.querySelector('[data-lobe-editor-variant="document"]')).not.toBeNull();
    });

    it('reports onInit once the document editor exists, so the body loads as usual', async () => {
      const onInit = vi.fn((editor: IEditor) => {
        editor.setDocument('json', body(['first line', 'second line']));
      });
      const { container } = render(<MinimalTestWrapper virtualized={{}} onInit={onInit} />);

      await waitFor(() => expect(onInit).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(container.textContent).toContain('second line'));
    });
  });

  // A room page keeps its editor mounted under display:none behind the stored body
  // until the room fills it. Layout below is simulated: a box under display:none has
  // none. The virtualized surface used to measure every row there at zero height and
  // lay out again without end (React #185); it now waits for a layout box.
  describe('virtualized surface in a hidden body host', () => {
    const ROWS = 300;
    const longBody = JSON.stringify({
      root: {
        children: Array.from({ length: ROWS }, (_, index) => ({
          children: [
            {
              detail: 0,
              format: 0,
              mode: 'normal',
              style: '',
              text: `Line ${index}`,
              type: 'text',
              version: 1,
            },
          ],
          direction: null,
          format: '',
          indent: 0,
          textFormat: 0,
          textStyle: '',
          type: 'paragraph',
          version: 1,
        })),
        direction: null,
        format: '',
        indent: 0,
        type: 'root',
        version: 1,
      },
    });

    const hasNoBox = (element: Element | null) => {
      for (let node = element as HTMLElement | null; node; node = node.parentElement) {
        if (node.style?.display === 'none') return true;
      }
      return false;
    };

    beforeEach(() => {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          disconnect() {}
          observe() {}
          unobserve() {}
        },
      );
      // Every laid-out block is 40px tall and the visible viewport 60px.
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        const size = hasNoBox(this) ? 0 : 40;
        return {
          bottom: size,
          height: size,
          left: 0,
          right: size ? 720 : 0,
          toJSON: () => ({}),
          top: 0,
          width: size ? 720 : 0,
          x: 0,
          y: 0,
        } as DOMRect;
      });
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return hasNoBox(this) ? 0 : 720;
      });
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        if (this.dataset.testid === 'scroll-pane') return 60;
        return hasNoBox(this) ? 0 : 40;
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const HiddenHost = memo(() => {
      const scrollContainer = useRef<HTMLDivElement>(null);
      return (
        <div data-testid="scroll-pane" ref={scrollContainer} style={{ overflowY: 'auto' }}>
          <div style={{ display: 'none' }}>
            <MinimalTestWrapper
              virtualized={{ scrollContainer }}
              onInit={(editor) => editor.setDocument('json', longBody)}
            />
          </div>
        </div>
      );
    });
    HiddenHost.displayName = 'HiddenHost';

    it('keeps laying out its rows instead of re-laying them out without end', async () => {
      const errors: unknown[] = [];
      vi.spyOn(console, 'error').mockImplementation((error: unknown) => {
        errors.push(error);
      });

      const { container } = render(<HiddenHost />);
      await waitFor(() => expect(container.textContent).toContain('Line 0'));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });

      expect(errors.map(String).join('\n')).not.toMatch(/Maximum update depth/);
      // Only the rows near the 60px viewport are mounted.
      expect(container.querySelectorAll('[data-virtual-editor-slot]').length).toBeLessThan(20);
    });
  });
});
