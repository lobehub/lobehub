import { isValidElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fileService } from '@/services/file';

import { confirmDeleteFile, confirmDeleteFiles } from './confirmDelete';

const confirmModal = vi.hoisted(() => vi.fn());
const selection = vi.hoisted(() => ({
  selectAllState: 'none' as string,
  selectedFileIds: ['a', 'b', 'c'] as string[],
}));

vi.mock('@/features/ResourceManager/store', () => ({
  useResourceManagerStore: { getState: () => selection },
}));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  confirmModal,
}));
vi.mock('i18next', () => ({
  t: (key: string, options?: { count?: number; used?: number }) =>
    [key, options?.count, options?.used].filter((part) => part !== undefined).join('|'),
}));
vi.mock('@/services/file', () => ({
  fileService: { countFileUsages: vi.fn(), getFileUsages: vi.fn() },
}));

const modal = () => confirmModal.mock.calls.at(-1)![0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('confirmDeleteFile', () => {
  it('lists the places a used file is in and names their count on the button', async () => {
    vi.mocked(fileService.getFileUsages).mockResolvedValue({
      hiddenCount: 1,
      items: [{ id: 'kb1', kind: 'knowledgeBase', referencedAt: null, title: 'Legal' }],
    });

    await confirmDeleteFile({ content: 'plain', fileId: 'file_1', onOk: vi.fn() });

    expect(fileService.getFileUsages).toHaveBeenCalledWith('file_1');
    expect(isValidElement(modal().content)).toBe(true);
    expect(modal().okText).toBe('FileManager.actions.deleteAndRemove|2');
  });

  it('keeps the plain confirmation for an unused file, a failed lookup, or a non-file', async () => {
    vi.mocked(fileService.getFileUsages).mockResolvedValueOnce({ hiddenCount: 0, items: [] });
    await confirmDeleteFile({ content: 'plain', fileId: 'file_1', onOk: vi.fn() });
    expect(modal()).toMatchObject({ content: 'plain', okText: undefined });

    vi.mocked(fileService.getFileUsages).mockRejectedValueOnce(new Error('offline'));
    await confirmDeleteFile({ content: 'plain', fileId: 'file_1', onOk: vi.fn() });
    expect(modal()).toMatchObject({ content: 'plain', okText: undefined });

    await confirmDeleteFile({ content: 'folder', onOk: vi.fn() });
    expect(fileService.getFileUsages).toHaveBeenCalledTimes(2);
    expect(modal()).toMatchObject({ content: 'folder', okText: undefined });
  });
});

describe('confirmDeleteFiles', () => {
  it('adds up the places across the selection', async () => {
    vi.mocked(fileService.countFileUsages).mockResolvedValue({ a: 2, b: 1 });
    const onOk = vi.fn(async () => {});

    await confirmDeleteFiles({
      content: 'plain',
      count: 3,
      onOk,
      resolveIds: async () => ['a', 'b', 'c'],
    });

    expect(modal()).toMatchObject({
      content: 'FileManager.actions.confirmDeleteMultiFilesUsed|3|2',
      okText: 'FileManager.actions.deleteAndRemove|3',
      onOk,
    });
  });

  it('does not describe a selection that changed while its usage was looked up', async () => {
    vi.mocked(fileService.countFileUsages).mockImplementation(async () => {
      // The delete reads the selection when confirmed; this one is no longer what was asked about.
      selection.selectedFileIds = ['d'];
      return { a: 1 };
    });

    await confirmDeleteFiles({
      content: 'plain',
      count: 3,
      onOk: vi.fn(async () => {}),
      resolveIds: async () => ['a', 'b', 'c'],
    });

    expect(confirmModal).not.toHaveBeenCalled();
    selection.selectedFileIds = ['a', 'b', 'c'];
  });

  it('still confirms with the plain text when the selection cannot be resolved', async () => {
    await confirmDeleteFiles({
      content: 'plain',
      count: 3,
      onOk: vi.fn(async () => {}),
      resolveIds: async () => {
        throw new Error('offline');
      },
    });

    expect(fileService.countFileUsages).not.toHaveBeenCalled();
    expect(modal()).toMatchObject({ content: 'plain', okText: 'delete' });
  });
});
