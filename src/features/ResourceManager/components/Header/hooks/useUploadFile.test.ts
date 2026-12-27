import { act, renderHook } from '@testing-library/react';
import { type ChangeEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import useUploadFile from './useUploadFile';

describe('useUploadFile', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('triggers the hidden file input click when opening file upload', () => {
    const onUpload = vi.fn();
    const { result } = renderHook(() => useUploadFile({ onUpload }));

    const input = document.createElement('input');
    const clickSpy = vi.spyOn(input, 'click').mockImplementation(() => {});
    result.current.fileUploadInputRef.current = input;

    act(() => {
      result.current.handleOpenFileUpload();
    });

    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('forwards selected files to onUpload and resets the input value', async () => {
    const onUpload = vi.fn();
    const { result } = renderHook(() => useUploadFile({ onUpload }));

    const file = new File(['hello'], 'notes.md', { type: 'text/markdown' });
    const target = { files: [file], value: 'C:\\fakepath\\notes.md' };

    await act(async () => {
      await result.current.handleFileUpload({
        target,
      } as unknown as ChangeEvent<HTMLInputElement>);
    });

    expect(onUpload).toHaveBeenCalledWith([file]);
    expect(target.value).toBe('');
  });

  it('ignores empty file selections', async () => {
    const onUpload = vi.fn();
    const { result } = renderHook(() => useUploadFile({ onUpload }));

    const target = { files: [], value: '' };

    await act(async () => {
      await result.current.handleFileUpload({
        target,
      } as unknown as ChangeEvent<HTMLInputElement>);
    });

    expect(onUpload).not.toHaveBeenCalled();
  });
});
