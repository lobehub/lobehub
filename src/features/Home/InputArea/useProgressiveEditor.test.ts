import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  type HomeEditorInputComponent,
  type HomeEditorInputLoader,
  useProgressiveEditor,
} from './useProgressiveEditor';

describe('useProgressiveEditor', () => {
  it('offers a retry after an import failure and keeps the fallback until it succeeds', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const load = vi
      .fn<HomeEditorInputLoader>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ default: () => null });
    try {
      const { result } = renderHook(() => useProgressiveEditor(load));
      await act(async () => {});
      expect(result.current.canRenderEditor).toBe(false);
      expect(result.current.retry).toBeTypeOf('function');
      await act(async () => result.current.retry?.());
      expect(result.current.retry).toBeUndefined();
      expect(result.current.canRenderEditor).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('waits for an active IME composition before replacing the fallback', async () => {
    let resolveEditor!: (module: { default: HomeEditorInputComponent }) => void;
    const loadEditor: HomeEditorInputLoader = vi.fn(
      () =>
        new Promise<{ default: HomeEditorInputComponent }>((resolve) => {
          resolveEditor = resolve;
        }),
    );
    const LoadedEditor: HomeEditorInputComponent = () => null;
    const { result } = renderHook(() => useProgressiveEditor(loadEditor));

    act(() => result.current.startComposition());

    await act(async () => {
      resolveEditor({ default: LoadedEditor });
      await Promise.resolve();
    });

    expect(result.current.EditorInput).toBe(LoadedEditor);
    expect(result.current.canRenderEditor).toBe(false);

    act(() => result.current.endComposition());

    expect(result.current.canRenderEditor).toBe(true);
  });
});
