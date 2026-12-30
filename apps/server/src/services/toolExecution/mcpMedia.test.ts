// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ToolCallContent } from '@/libs/mcp';

import { createRunMcpMediaProcessor } from './mcpMedia';

const uploadBase64 = vi.hoisted(() => vi.fn());

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { uploadBase64 };
  }),
}));
vi.mock('./serverRuntimes/resolveWorkspaceScope', () => ({
  resolveContentWorkspaceId: async () => 'workspace-1',
}));

const blocks: ToolCallContent[] = [
  { text: 'Screenshot taken', type: 'text' },
  { data: 'aW1hZ2U=', mimeType: 'image/png', type: 'image' },
];

describe('createRunMcpMediaProcessor', () => {
  beforeEach(() => vi.clearAllMocks());

  it('replaces image bytes with the stored file URL', async () => {
    uploadBase64.mockResolvedValue({ fileId: 'f', key: 'k', url: 'https://files.test/f' });
    const process = createRunMcpMediaProcessor({ serverDB: {} as never, userId: 'user-1' })!;

    await expect(process(blocks)).resolves.toEqual([
      blocks[0],
      { data: 'https://files.test/f', mimeType: 'image/png', type: 'image' },
    ]);
  });

  it('keeps the blocks as returned when storage fails, without failing the call', async () => {
    uploadBase64.mockRejectedValue(new Error('storage quota exceeded'));
    const process = createRunMcpMediaProcessor({ serverDB: {} as never, userId: 'user-1' })!;

    await expect(process(blocks)).resolves.toEqual(blocks);
  });

  it('stores nothing for a run without a user', () => {
    expect(createRunMcpMediaProcessor({ serverDB: {} as never })).toBeUndefined();
  });
});
