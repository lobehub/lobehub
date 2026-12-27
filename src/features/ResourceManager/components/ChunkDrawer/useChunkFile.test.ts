import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useChunkFile } from './useChunkFile';

const fetchFile = vi.hoisted(() => vi.fn());

vi.mock('@/store/file', () => ({
  fileManagerSelectors: {
    getFileByChunkTargetId: (id: string) => () =>
      id === 'local' ? { id, url: '/local.webm' } : undefined,
  },
  useFileStore: (select: (store: unknown) => unknown) =>
    select({ useFetchKnowledgeItem: fetchFile }),
}));

it('loads a cross-folder video by its backing id and uses listed playback URLs directly', () => {
  fetchFile.mockImplementation((id?: string) => ({
    data: id ? { fileType: 'video/mp4', id, url: '/clip.mp4' } : undefined,
  }));
  const { result, rerender } = renderHook((id) => useChunkFile(id), { initialProps: 'file_video' });
  expect(fetchFile).toHaveBeenCalledWith('file_video');
  expect(result.current?.url).toBe('/clip.mp4');
  rerender('local');
  expect(fetchFile).toHaveBeenLastCalledWith(undefined);
  expect(result.current?.url).toBe('/local.webm');
});
