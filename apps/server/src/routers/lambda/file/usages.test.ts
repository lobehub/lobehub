// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { resolveUsageFileIds } from './usages';

describe('resolveUsageFileIds', () => {
  it("counts a parsed upload's backing file, and only files the caller can reach", async () => {
    const reachable = new Set(['file_a', 'file_b']);
    const ctx = {
      documentModel: {
        findByIds: vi.fn(async () => [
          { fileId: 'file_b', id: 'docs_1' },
          { fileId: null, id: 'docs_2' },
        ]),
      },
      fileModel: {
        findByIds: vi.fn(async (ids: string[]) =>
          ids.filter((id) => reachable.has(id)).map((id) => ({ id })),
        ),
      },
    };

    await expect(
      resolveUsageFileIds(ctx as never, ['file_a', 'docs_1', 'docs_2', 'file_hidden']),
    ).resolves.toEqual(['file_a', 'file_b']);
    expect(ctx.documentModel.findByIds).toHaveBeenCalledWith(['docs_1', 'docs_2', 'file_hidden']);
  });

  it('skips the document lookup when every id is a file', async () => {
    const ctx = {
      documentModel: { findByIds: vi.fn() },
      fileModel: { findByIds: vi.fn(async (ids: string[]) => ids.map((id) => ({ id }))) },
    };

    await expect(resolveUsageFileIds(ctx as never, ['file_a'])).resolves.toEqual(['file_a']);
    expect(ctx.documentModel.findByIds).not.toHaveBeenCalled();
  });
});
