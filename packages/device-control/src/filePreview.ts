import { constants } from 'node:fs';
import { copyFile, mkdir, open, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { buffer as readBuffer } from 'node:stream/consumers';

import { WORKSPACE_HTML_ARTIFACT_MAX_FILE_BYTES } from '@lobechat/html-artifact/limits';
import {
  DEVICE_FILE_BYTES_LIMIT,
  type DeviceFileExportBytes,
  type DeviceFileExportParams,
} from '@lobechat/types';
import { getMimeType, resolveMimeType } from '@lobechat/utils/mimeType';

import type {
  CopyAssetForPublishParams,
  CopyAssetForPublishResult,
  ExternalAssetForPublishParams,
  ExternalAssetForPublishResult,
  LocalFilePreview,
  LocalFilePreviewFailureCode,
  LocalFilePreviewResult,
  LocalFilePreviewUrlParams,
} from './types';

/** Device-side ceiling for a single publish asset, shared with the Electron main process. */
export const EXTERNAL_PUBLISH_ASSET_MAX_BYTES = WORKSPACE_HTML_ARTIFACT_MAX_FILE_BYTES;

const TEXT_PREVIEW_MIME_TYPES = new Set([
  'application/graphql',
  'application/javascript',
  'application/json',
  'application/markdown',
  'application/toml',
  'application/xml',
  'application/yaml',
  'text/markdown',
  'text/mdx',
  'text/x-markdown',
]);

const normalizeContentType = (contentType: string): string => contentType.split(';')[0].trim();

const isTextPreviewMimeType = (contentType: string): boolean => {
  const bare = normalizeContentType(contentType);
  return bare.startsWith('text/') || TEXT_PREVIEW_MIME_TYPES.has(bare);
};

/** Binary documents the in-app portal can preview (or offer to download). */
const DOCUMENT_PREVIEW_MIME_TYPES = new Set([
  'application/msword',
  'application/pdf',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const serializePreviewFile = (buffer: Buffer, contentType: string): LocalFilePreview => {
  if (contentType.startsWith('image/')) {
    return { base64: buffer.toString('base64'), contentType, type: 'image' };
  }
  if (isTextPreviewMimeType(contentType)) {
    return { content: buffer.toString('utf8'), contentType, type: 'text' };
  }
  if (
    DOCUMENT_PREVIEW_MIME_TYPES.has(normalizeContentType(contentType)) &&
    buffer.byteLength <= DEVICE_FILE_BYTES_LIMIT
  ) {
    return { base64: buffer.toString('base64'), contentType, type: 'document' };
  }
  if (normalizeContentType(contentType) === 'application/pdf') {
    return { contentType, type: 'pdf' };
  }
  if (contentType.startsWith('video/')) {
    return { contentType, type: 'video' };
  }
  return { contentType, type: 'binary' };
};

// Edited-file records can carry `~`-prefixed paths (the file tools expand the
// home directory at write time) — expand them before resolving so the preview
// targets the file that was actually written, not `<cwd>/~/...`.
// Mirrors local-file-shell's `expandTilde`: slice off the full `~/` / `~\`
// prefix so the separator never survives as a literal filename character on
// POSIX.
const expandHomePath = (target: string): string => {
  if (target === '~') return homedir();
  if (target.startsWith('~/') || target.startsWith('~\\')) {
    return path.join(homedir(), target.slice(2));
  }
  return target;
};

/**
 * Terminal reason of a filesystem failure while previewing a file, or
 * `undefined` for one worth retrying (I/O error, busy, …). Shared with the
 * desktop preview protocol so both transports classify the same way.
 */
export const localFilePreviewFailureCode = (
  error: unknown,
): LocalFilePreviewFailureCode | undefined => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'not_found';
  if (code === 'EACCES' || code === 'EPERM') return 'forbidden';
  return undefined;
};

/** A preview read refused because the file resolves outside the approved roots. */
export const outsideWorkspacePreviewFailure = (): LocalFilePreviewResult => ({
  code: 'forbidden',
  error: 'File is outside the approved workspace',
  success: false,
});

/** The failed result for a thrown preview error, with its terminal code if any. */
export const toLocalFilePreviewFailure = (error: unknown): LocalFilePreviewResult => {
  const code = localFilePreviewFailureCode(error);
  return { ...(code && { code }), error: (error as Error).message, success: false };
};

/** Resolve the real path, tolerating non-existent targets. */
const safeRealpath = async (target: string): Promise<string> => {
  try {
    return await realpath(target);
  } catch {
    return path.resolve(target);
  }
};

/**
 * Portable file preview for the CLI (and any non-desktop device): read the file
 * from disk and serialize it. The file must resolve inside `workingDirectory` —
 * the same containment guarantee the desktop's preview-protocol manager
 * enforces — so a remote caller can't read arbitrary paths on the device.
 *
 * `accept: 'image'` restricts the preview to image content types.
 */
export const defaultGetLocalFilePreview = async (
  params: LocalFilePreviewUrlParams,
): Promise<LocalFilePreviewResult> => {
  const { accept, path: filePath, workingDirectory } = params;

  try {
    if (!workingDirectory) {
      return { error: 'Missing working directory', success: false };
    }

    const isWithin = (target: string, base: string) =>
      target === base || target.startsWith(`${base}${path.sep}`);
    const lexicalRoot = path.resolve(expandHomePath(workingDirectory));
    const realRoot = await safeRealpath(lexicalRoot);
    const lexicalFile = path.resolve(expandHomePath(filePath));
    let realFile: string;
    try {
      realFile = await realpath(lexicalFile);
    } catch (error) {
      const failure = localFilePreviewFailureCode(error);
      // A deleted file has no real path to contain; judge it by where it was.
      if (
        failure === 'not_found' &&
        (isWithin(lexicalFile, lexicalRoot) || isWithin(lexicalFile, realRoot))
      )
        return { code: 'not_found', error: (error as Error).message, success: false };
      realFile = lexicalFile;
    }
    const withinRoot = isWithin(realFile, realRoot);
    if (!withinRoot) return outsideWorkspacePreviewFailure();

    const stats = await stat(realFile);
    if (!stats.isFile()) {
      return { code: 'not_found', error: 'Path is not a file', success: false };
    }

    // Oversized documents can only ever produce the content-less fallback —
    // detect them by extension so the daemon never reads a 100 MB report into
    // memory just to discard it.
    if (stats.size > DEVICE_FILE_BYTES_LIMIT) {
      const extensionType = normalizeContentType(getMimeType(realFile));
      if (DOCUMENT_PREVIEW_MIME_TYPES.has(extensionType)) {
        if (accept === 'image') {
          return { error: 'File is not an image', success: false };
        }
        return {
          preview:
            extensionType === 'application/pdf'
              ? { contentType: extensionType, type: 'pdf' }
              : { contentType: extensionType, type: 'binary' },
          success: true,
        };
      }
    }

    const buffer = await readFile(realFile);
    const contentType = await resolveMimeType(realFile, buffer);
    if (accept === 'image' && !contentType.startsWith('image/')) {
      return { error: 'File is not an image', success: false };
    }

    return { preview: serializePreviewFile(buffer, contentType), success: true };
  } catch (error) {
    return toLocalFilePreviewFailure(error);
  }
};

/** A distinct gateway RPC so old clients cannot accidentally return a lossy or unchecked preview. */
export const readFileForExport = async (
  { approvedRoot, path: file, workingDirectory }: DeviceFileExportParams,
  isRootApproved?: (realRoot: string) => boolean,
): Promise<DeviceFileExportBytes> => {
  if (
    ![approvedRoot, workingDirectory, file].every(
      (p) => typeof p === 'string' && path.isAbsolute(p),
    )
  )
    throw new Error('Export requires absolute workspace paths');
  const [root, cwd, target] = await Promise.all([
    realpath(approvedRoot),
    realpath(workingDirectory),
    realpath(file),
  ]);
  const contains = (base: string, target: string) => {
    const rel = path.relative(base, target);
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  if (
    !contains(root, cwd) ||
    !contains(cwd, target) ||
    (isRootApproved && !isRootApproved(root) && !isRootApproved(cwd))
  )
    throw new Error('File is outside the approved workspace');

  // Do not block opening a FIFO. Size, type and bounded read use one fd.
  const handle = await open(
    target,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  );
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error('Export requires a regular file');
    if (stats.size > DEVICE_FILE_BYTES_LIMIT)
      throw new Error('File exceeds the 20 MiB device export limit');
    const bytes = await readBuffer(
      handle.createReadStream({ autoClose: false, end: DEVICE_FILE_BYTES_LIMIT }),
    );
    if (bytes.length > DEVICE_FILE_BYTES_LIMIT)
      throw new Error('File exceeds the 20 MiB device export limit');
    return { base64: bytes.toString('base64'), contentType: await resolveMimeType(target, bytes) };
  } finally {
    await handle.close();
  }
};

/** The caller's byte limit, never above the publish ceiling. */
export const externalAssetByteLimit = (maxBytes?: number): number =>
  typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes >= 0
    ? Math.min(maxBytes, EXTERNAL_PUBLISH_ASSET_MAX_BYTES)
    : EXTERNAL_PUBLISH_ASSET_MAX_BYTES;

export const defaultReadExternalAssetForPublish = async ({
  maxBytes,
  path: filePath,
  workingDirectory,
}: ExternalAssetForPublishParams): Promise<ExternalAssetForPublishResult> => {
  try {
    if (!workingDirectory) return { error: 'Missing working directory', success: false };
    const expandedPath = expandHomePath(filePath);
    const resolvedPath = path.isAbsolute(expandedPath)
      ? expandedPath
      : path.resolve(expandHomePath(workingDirectory), expandedPath);
    const realFile = await realpath(resolvedPath);
    const stats = await stat(realFile);
    if (!stats.isFile()) return { error: 'Path is not a file', success: false };
    // Reject by size before reading: the renderer's limit check only runs after
    // the whole file has been read and base64-encoded into a gateway response.
    const limit = externalAssetByteLimit(maxBytes);
    if (stats.size > limit) {
      return { error: 'File is too large to publish', success: false };
    }

    const buffer = await readFile(realFile);
    // The file can grow between the stat and the read: judge what was read.
    if (buffer.length > limit) return { error: 'File is too large to publish', success: false };
    return {
      base64: buffer.toString('base64'),
      contentType: await resolveMimeType(realFile, buffer),
      success: true,
    };
  } catch (error) {
    return { error: (error as Error).message, success: false };
  }
};

const resolvePublishPath = (target: string, workingDirectory: string): string => {
  const expanded = expandHomePath(target);
  return path.isAbsolute(expanded)
    ? expanded
    : path.resolve(expandHomePath(workingDirectory), expanded);
};

// The destination usually does not exist yet, so realpath the nearest existing
// ancestor and re-append the missing tail; otherwise a symlinked tmp root
// (`/var` → `/private/var`) never matches the realpath'd workspace root.
const realpathForCreate = async (target: string): Promise<string> => {
  const missing: string[] = [];
  let current = path.resolve(target);
  for (;;) {
    try {
      return path.join(await realpath(current), ...missing);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...missing);
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
};

export const defaultCopyAssetForPublish = async ({
  from,
  to,
  workingDirectory,
}: CopyAssetForPublishParams): Promise<CopyAssetForPublishResult> => {
  try {
    if (!workingDirectory) return { error: 'Missing working directory', success: false };
    const realRoot = await safeRealpath(expandHomePath(workingDirectory));
    const target = await realpathForCreate(resolvePublishPath(to, workingDirectory));
    if (!target.startsWith(`${realRoot}${path.sep}`)) {
      return { error: 'Destination is outside the approved workspace', success: false };
    }

    const realSource = await realpath(resolvePublishPath(from, workingDirectory));
    const stats = await stat(realSource);
    if (!stats.isFile()) return { error: 'Path is not a file', success: false };
    if (stats.size > EXTERNAL_PUBLISH_ASSET_MAX_BYTES) {
      return { error: 'File is too large to publish', success: false };
    }

    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(realSource, target);
    return { success: true };
  } catch (error) {
    return { error: (error as Error).message, success: false };
  }
};
