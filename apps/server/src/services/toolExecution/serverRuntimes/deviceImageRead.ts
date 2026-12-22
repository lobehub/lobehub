import { randomUUID } from 'node:crypto';

import { getLocalImageMimeType, MAX_IMAGE_READ_BYTES } from '@lobechat/local-file-shell/read-image';
import { FileSource } from '@lobechat/types';
import debug from 'debug';
import { basename, dirname, isAbsolute } from 'pathe';

import { businessFileUploadCheck } from '@/business/server/lambda-routers/file';
import type { LobeChatDatabase, Transaction } from '@/database/type';
import { deviceGateway } from '@/server/services/deviceGateway';
import { FileService } from '@/server/services/file';

const log = debug('lobe-server:device-image-read');

/** What `readLocalImageFile` returns when the device could not upload the image. */
const UPLOAD_UNAVAILABLE = /^\[Image: [^\n]*\] \(upload unavailable/;

interface DeviceReadResult {
  content?: string;
  state?: unknown;
  success?: boolean;
}

interface DeviceImageReadContext {
  args: { path?: unknown } | undefined;
  /** The cwd the device resolved a relative path against. */
  cwd?: string;
  deviceId: string;
  /** The gateway pool the device is addressed under. */
  deviceWorkspaceId?: string;
  /** The workspace the uploaded file belongs to. */
  getContentWorkspaceId: () => Promise<string | undefined>;
  serverDB?: LobeChatDatabase;
  userId: string;
}

/**
 * Lets the model see an image the device could only name.
 *
 * `readFile` on a device uploads an image with the device's own credentials. A
 * LobeHub-managed device never gives those to a tool (`getToolAuth` in
 * `lh connect`), so its image reads come back as an
 * `[Image: …] (upload unavailable …)` placeholder and the model cannot see an
 * image it has just made. The server reads the same file over the gateway and
 * uploads it itself, as it does for exportFile, then returns the result a
 * device upload produces. That reads nothing the device read did not. Any
 * failure keeps the device's placeholder.
 */
export const uploadDeviceImageRead = async <T extends DeviceReadResult>(
  result: T,
  {
    args,
    cwd,
    deviceId,
    deviceWorkspaceId,
    getContentWorkspaceId,
    serverDB,
    userId,
  }: DeviceImageReadContext,
): Promise<T> => {
  const path = typeof args?.path === 'string' ? args.path : undefined;
  const state = result.state as { content?: unknown; images?: unknown[] } | undefined;
  if (
    !result.success ||
    !path ||
    !serverDB ||
    state?.images?.length ||
    typeof state?.content !== 'string' ||
    !UPLOAD_UNAVAILABLE.test(state.content)
  )
    return result;
  const mediaType = getLocalImageMimeType(path);
  if (!mediaType) return result;
  // Resolve against the same base the device's read used: the run's cwd, or
  // without one the device's home (`~/…`) or its own process cwd (`.`), which
  // the device expands for this RPC exactly as `readFile` did.
  const workingDirectory =
    cwd ?? (isAbsolute(path) ? dirname(path) : /^~(?:[/\\]|$)/.test(path) ? '~' : '.');

  try {
    const read = await deviceGateway.readExternalAssetForPublish({
      deviceId,
      maxBytes: MAX_IMAGE_READ_BYTES,
      path,
      userId,
      workingDirectory,
      workspaceId: deviceWorkspaceId,
    });
    if (!read.success || typeof read.base64 !== 'string') {
      log('device image read failed for %s: %s', path, read.error);
      return result;
    }
    const buffer = Buffer.from(read.base64, 'base64');
    if (!buffer.length || buffer.length > MAX_IMAGE_READ_BYTES) return result;

    const fileType = read.contentType?.startsWith('image/') ? read.contentType : mediaType;
    const filename = basename(path);
    // Stored like an exportFile upload: inside the user's quota, private to
    // them, and kept out of the library as a tool result.
    const workspaceId = await getContentWorkspaceId();
    const pathname = `files/${userId}/${randomUUID()}/${filename}`;
    const quotaCheck = (transaction?: Transaction) =>
      businessFileUploadCheck({
        actualSize: buffer.length,
        inputSize: buffer.length,
        transaction,
        url: pathname,
        userId,
        workspaceId,
      });
    await quotaCheck();
    const { fileId, url } = await new FileService(serverDB, userId, workspaceId).uploadFromBuffer(
      buffer,
      fileType,
      pathname,
      quotaCheck,
      { owner: { type: 'message' }, source: FileSource.ToolResult, visibility: 'private' },
    );

    // The text window of the placeholder goes; anything else the run attached
    // to the state (agent files found next to the image) stays.
    const {
      charCount: _charCount,
      endLine: _endLine,
      loc: _loc,
      startLine: _startLine,
      totalCharCount: _totalCharCount,
      totalLines: _totalLines,
      truncated: _truncated,
      ...kept
    } = state as Record<string, unknown>;
    const content = `[Image: ${filename}]`;
    return {
      ...result,
      content,
      state: {
        ...kept,
        content,
        filename,
        fileType,
        images: [{ fileId, mediaType: fileType, url }],
        path,
      },
    };
  } catch (error) {
    log('device image upload failed for %s: %O', path, error);
    return result;
  }
};
