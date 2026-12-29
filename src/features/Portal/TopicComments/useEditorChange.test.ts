/**
 * @vitest-environment happy-dom
 */
import type { IEditor } from '@lobehub/editor';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useEditorChange } from './useEditorChange';

const editorWith = (content: string) =>
  ({
    getDocument: (type: string) => (type === 'json' ? { root: { text: content } } : content),
  }) as unknown as IEditor;

describe('useEditorChange', () => {
  it('reports the first change', () => {
    const onChange = vi.fn();
    const { result } = renderHook(() => useEditorChange(onChange));

    result.current(editorWith('a'));

    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      content: 'a',
      editorData: { root: { text: 'a' } },
    });
  });

  it('keeps one handler and calls the latest callback when the host renders again', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, result } = renderHook(({ onChange }) => useEditorChange(onChange), {
      initialProps: { onChange: first },
    });
    const handler = result.current;
    handler(editorWith('a'));
    rerender({ onChange: second });

    // A new handler would make the editor subscribe again, which is where changes got lost.
    expect(result.current).toBe(handler);
    handler(editorWith('ab'));
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: 'ab' }));
  });

  it('stays silent when the value did not change', () => {
    const onChange = vi.fn();
    const { result } = renderHook(() => useEditorChange(onChange));

    result.current(editorWith('a'));
    result.current(editorWith('a'));

    expect(onChange).toHaveBeenCalledOnce();
  });
});
