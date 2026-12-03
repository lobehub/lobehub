import { randomUUID } from 'node:crypto';

import type { ExportFileResult } from '@lobechat/builtin-tool-skills/executionRuntime';
import { DEVICE_FILE_BYTES_LIMIT, FileSource } from '@lobechat/types';
import { isValidDirectoryName } from '@lobechat/utils/directoryName';
import { resolve } from 'pathe';

import { businessFileUploadCheck } from '@/business/server/lambda-routers/file';
import { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase, Transaction } from '@/database/type';
import { deviceGateway, isPathWithinRoot } from '@/server/services/deviceGateway';
import type { FileService } from '@/server/services/file';

/** The gateway carries only a contained read; the server owns the upload and its quota. */
export const exportDeviceFile = async (params: {
  db: LobeChatDatabase;
  deviceId: string;
  deviceWorkspaceId?: string;
  fileService: FileService;
  filename: string;
  path: string;
  userId: string;
  workingDirectory?: string;
  workspaceId?: string;
}): Promise<ExportFileResult> => {
  const {
    db,
    deviceId,
    deviceWorkspaceId,
    fileService,
    filename,
    userId,
    workingDirectory,
    workspaceId,
  } = params;
  if (!workingDirectory || !params.path)
    throw new Error('Device export requires a file in the selected working directory.');
  if (!isValidDirectoryName(filename, workingDirectory))
    throw new Error('Pass a filename without a directory.');
  const path = resolve(workingDirectory, params.path);
  if (!isPathWithinRoot(workingDirectory, path))
    throw new Error('File is outside the selected working directory.');

  const devices = new DeviceModel(db, userId, deviceWorkspaceId);
  const device = deviceWorkspaceId
    ? await devices.findWorkspaceDeviceById(deviceId)
    : await devices.findPersonalByDeviceId(deviceId);
  const approvedRoots = [
    ...(device?.workingDirs ?? []).flatMap((dir) => [dir.path, dir.git?.activeWorktree]),
    device?.defaultCwd,
  ];
  const approvedRoot = approvedRoots.find(
    (root) => root && isPathWithinRoot(root, workingDirectory),
  );
  if (!approvedRoot)
    throw new Error('The selected device or its working directory is no longer available.');

  const { base64, contentType } = await deviceGateway.readFileForExport({
    approvedRoot,
    deviceId,
    path,
    userId,
    workingDirectory,
    workspaceId: deviceWorkspaceId,
  });
  if (typeof base64 !== 'string' || typeof contentType !== 'string')
    throw new Error('Invalid device export payload.');
  if (base64.length > 4 * Math.ceil(DEVICE_FILE_BYTES_LIMIT / 3))
    throw new Error('File exceeds the 20 MiB device export limit.');
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length > DEVICE_FILE_BYTES_LIMIT || buffer.toString('base64') !== base64)
    throw new Error('Invalid device export payload.');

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
  const { fileId, url } = await fileService.uploadFromBuffer(
    buffer,
    contentType,
    pathname,
    quotaCheck,
    { source: FileSource.ToolResult, visibility: 'private' },
  );
  return {
    fileId,
    filename,
    mimeType: contentType,
    size: buffer.length,
    success: true,
    url,
  };
};
