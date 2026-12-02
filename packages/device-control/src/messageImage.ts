import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';

import { MAX_IMAGE_READ_BYTES } from '@lobechat/local-file-shell/read-image';
import { resolveMimeType } from '@lobechat/utils/mimeType';

import { outsideWorkspacePreviewFailure, toLocalFilePreviewFailure } from './filePreview';
import type { LocalFilePreviewResult } from './types';

interface MessageImageParams {
  path: string;
  scratchpad: boolean;
  workingDirectory: string;
}

/** A chat render may read only bounded raster data within its approved root. */
export const getMessageImagePreview = async (
  params: MessageImageParams,
): Promise<LocalFilePreviewResult> => {
  try {
    const root = await realpath(params.workingDirectory);
    if (params.scratchpad) {
      // Only /tmp itself may alias /private/tmp. A symlink replacing the CC
      // session or its scratchpad must never turn another directory into this root.
      const scratch =
        /^\/(?:private\/)?tmp\/(claude-(\d+)\/[^/]+\/[\da-f-]{36}\/scratchpad)$/i.exec(
          params.workingDirectory,
        );
      if (
        !scratch ||
        scratch[2] !== String(process.getuid?.()) ||
        root !== path.join(await realpath('/tmp'), scratch[1]!)
      )
        return outsideWorkspacePreviewFailure();
    }
    const file = await realpath(params.path);
    const relative = path.relative(root, file);
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative)
    )
      return outsideWorkspacePreviewFailure();
    const handle = await open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > MAX_IMAGE_READ_BYTES)
        return { error: 'Unsupported image size', success: false };
      const buffer = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) return { error: 'Incomplete image', success: false };
        offset += bytesRead;
      }
      // Ignore the extension: a renamed document must never leave the node.
      const contentType = await resolveMimeType('', buffer);
      if (!/^image\/(?:avif|gif|jpeg|png|webp)$/.test(contentType))
        return { error: 'Unsupported image format', success: false };
      return {
        preview: { base64: buffer.toString('base64'), contentType, type: 'image' },
        success: true,
      };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return toLocalFilePreviewFailure(error);
  }
};
