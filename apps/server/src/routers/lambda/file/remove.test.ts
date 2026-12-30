// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { assertFileNotInRestrictedKnowledgeBase } from '../_helpers/knowledgeBaseAccess';
import {
  assertFilesNotInRestrictedKnowledgeBase,
  deleteWithGenerationKeys,
  FILE_ACCESS_CHECK_CONCURRENCY,
} from './remove';

vi.mock('../_helpers/knowledgeBaseAccess', () => ({
  assertFileNotInRestrictedKnowledgeBase: vi.fn(),
}));

const ctx = { workspaceId: 'ws-1' } as Parameters<
  typeof assertFilesNotInRestrictedKnowledgeBase
>[0];
const files = Array.from({ length: 12 }, (_, i) => ({ id: `file-${i}` }));

describe('assertFilesNotInRestrictedKnowledgeBase', () => {
  beforeEach(() => {
    vi.mocked(assertFileNotInRestrictedKnowledgeBase).mockReset();
  });

  it('checks every file and caps the checks in flight', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    vi.mocked(assertFileNotInRestrictedKnowledgeBase).mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
    });

    await assertFilesNotInRestrictedKnowledgeBase(ctx, files);

    expect(vi.mocked(assertFileNotInRestrictedKnowledgeBase).mock.calls).toEqual(
      files.map((file) => [ctx, file.id]),
    );
    expect(maxInFlight).toBe(FILE_ACCESS_CHECK_CONCURRENCY);
  });

  it('rejects with the first restricted-file error', async () => {
    const error = new Error('restricted');
    vi.mocked(assertFileNotInRestrictedKnowledgeBase).mockImplementation(async (_ctx, id) => {
      if (id === 'file-3') throw error;
    });

    await expect(assertFilesNotInRestrictedKnowledgeBase(ctx, files)).rejects.toBe(error);
  });
});

describe('deleteWithGenerationKeys', () => {
  it('detaches layer files and reads generation keys before the delete, removing them after', async () => {
    const calls: string[] = [];
    const ctx = {
      fileService: {
        deleteFiles: vi.fn(async (keys: string[]) => calls.push(`deleteFiles:${keys.join(',')}`)),
      },
      generationModel: {
        detachLayerFiles: vi.fn(async () => {
          calls.push('detach');
          return ['layer-2_thumb.webp'];
        }),
        findOwnedStorageKeysByFileIds: vi.fn(async () => {
          calls.push('findKeys');
          return ['thumb.webp', 'layer-1_thumb.webp'];
        }),
      },
    };

    const result = await deleteWithGenerationKeys(
      ctx,
      ['file-1'],
      async () => {
        calls.push('deleteRows');
        return { url: 'composite.png' };
      },
      true,
    );

    expect(result).toEqual({ url: 'composite.png' });
    expect(ctx.generationModel.findOwnedStorageKeysByFileIds).toHaveBeenCalledWith(['file-1']);
    expect(ctx.generationModel.detachLayerFiles).toHaveBeenCalledWith(['file-1']);
    expect(calls).toEqual([
      'detach',
      'findKeys',
      'deleteRows',
      'deleteFiles:layer-2_thumb.webp,thumb.webp,layer-1_thumb.webp',
    ]);
  });

  it('skips storage deletion for files without generations', async () => {
    const ctx = {
      fileService: { deleteFiles: vi.fn() },
      generationModel: {
        detachLayerFiles: vi.fn(async () => []),
        findOwnedStorageKeysByFileIds: vi.fn(async () => []),
      },
    };

    await deleteWithGenerationKeys(ctx, ['file-1'], async () => undefined, true);

    expect(ctx.fileService.deleteFiles).not.toHaveBeenCalled();
  });

  it('keeps generation objects but still detaches layers when the deployment keeps stored files', async () => {
    const ctx = {
      fileService: { deleteFiles: vi.fn() },
      generationModel: {
        detachLayerFiles: vi.fn(async () => ['layer-1_thumb.webp']),
        findOwnedStorageKeysByFileIds: vi.fn(async () => ['thumb.webp']),
      },
    };
    const deleteRows = vi.fn(async () => 'deleted');

    const result = await deleteWithGenerationKeys(ctx, ['file-1'], deleteRows, false);

    expect(result).toBe('deleted');
    expect(deleteRows).toHaveBeenCalledOnce();
    expect(ctx.generationModel.detachLayerFiles).toHaveBeenCalledWith(['file-1']);
    expect(ctx.generationModel.findOwnedStorageKeysByFileIds).not.toHaveBeenCalled();
    expect(ctx.fileService.deleteFiles).not.toHaveBeenCalled();
  });
});
