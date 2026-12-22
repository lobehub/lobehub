import { randomUUID } from 'node:crypto';

import type { ExportFileResult } from '@lobechat/builtin-tool-skills/executionRuntime';
import { DEVICE_FILE_BYTES_LIMIT, FileSource } from '@lobechat/types';
import { isValidDirectoryName } from '@lobechat/utils/directoryName';
import { dirname, isAbsolute, resolve } from 'pathe';

import { businessFileUploadCheck } from '@/business/server/lambda-routers/file';
import { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase, Transaction } from '@/database/type';
import { deviceGateway, isPathWithinRoot } from '@/server/services/deviceGateway';
import type { FileService } from '@/server/services/file';

const NO_WORKING_DIRECTORY_RELATIVE_PATH_MESSAGE =
  'This device run has no working directory, so a relative path has nothing to resolve against. Pass the absolute path of the file on the device (print it with `realpath <file>`, or `Resolve-Path <file>` in PowerShell).';

interface DeviceExportParams {
  db: LobeChatDatabase;
  deviceId: string;
  deviceWorkspaceId?: string;
  filename: string;
  fileService: FileService;
  path: string;
  userId: string;
  workingDirectory?: string;
  workspaceId?: string;
}

/** The run's device, looked up in the pool the run addresses it under. */
const findDevice = ({ db, deviceId, deviceWorkspaceId, userId }: DeviceExportParams) => {
  const devices = new DeviceModel(db, userId, deviceWorkspaceId);
  return deviceWorkspaceId
    ? devices.findWorkspaceDeviceById(deviceId)
    : devices.findPersonalByDeviceId(deviceId);
};

/**
 * A run with a working directory exports only from inside it: the device
 * re-checks the path against the approved root it was given (see
 * `readFileForExport` in device-control).
 */
const readFromWorkingDirectory = async (
  params: DeviceExportParams & { workingDirectory: string },
) => {
  const { deviceId, deviceWorkspaceId, userId, workingDirectory } = params;
  const path = resolve(workingDirectory, params.path);
  // Skill scripts run in the skill's own directory, outside the working
  // directory, so name the directory the file has to be copied into.
  if (!isPathWithinRoot(workingDirectory, path))
    throw new Error(
      `File is outside the working directory (${workingDirectory}). Copy it into that directory, then call exportFile with the new path.`,
    );

  const device = await findDevice(params);
  const approvedRoots = [
    ...(device?.workingDirs ?? []).flatMap((dir) => [dir.path, dir.git?.activeWorktree]),
    device?.defaultCwd,
  ];
  const approvedRoot = approvedRoots.find(
    (root) => root && isPathWithinRoot(root, workingDirectory),
  );
  if (!approvedRoot)
    throw new Error('The selected device or its working directory is no longer available.');

  return deviceGateway.readFileForExport({
    approvedRoot,
    deviceId,
    path,
    userId,
    workingDirectory,
    workspaceId: deviceWorkspaceId,
  });
};

/**
 * A run without a working directory has no root to contain the path in, so the
 * file the user approves in this exportFile call is the whole grant. That is no
 * wider than the run already is: its execScript runs any command on the same
 * device under the same approval mode. The device reads it with the RPC it
 * already serves for user-chosen files outside any workspace (desktop and
 * `lh connect` alike, so no client update is needed), and still refuses the
 * agent credential store.
 */
const readApprovedFile = async (params: DeviceExportParams) => {
  const { deviceId, deviceWorkspaceId, path, userId } = params;
  if (!isAbsolute(path)) throw new Error(NO_WORKING_DIRECTORY_RELATIVE_PATH_MESSAGE);
  if (!(await findDevice(params))) throw new Error('The selected device is no longer available.');

  const result = await deviceGateway.readExternalAssetForPublish({
    deviceId,
    // Refused on the device before the bytes cross the gateway; older clients
    // still stop at the payload check below.
    maxBytes: DEVICE_FILE_BYTES_LIMIT,
    path,
    userId,
    workingDirectory: dirname(path),
    workspaceId: deviceWorkspaceId,
  });
  if (!result.success) {
    if (result.error?.includes('Unknown device RPC method'))
      throw new Error(
        'The selected device runs a client too old to export files. Ask the user to update it.',
      );
    if (result.error?.includes('too large'))
      throw new Error('File exceeds the 20 MiB device export limit.');
    throw new Error(
      `Cannot read ${path} on the selected device: ${result.error || 'unknown error'}. Check the path exists and the device is online.`,
    );
  }
  return { base64: result.base64, contentType: result.contentType };
};

/** The gateway carries only the read; the server owns the upload and its quota. */
export const exportDeviceFile = async (params: DeviceExportParams): Promise<ExportFileResult> => {
  const { fileService, filename, userId, workingDirectory, workspaceId } = params;
  if (!params.path)
    throw new Error(
      workingDirectory
        ? 'Pass the path of a file inside the working directory.'
        : 'Pass the absolute path of the file on the device.',
    );
  if (!isValidDirectoryName(filename, workingDirectory ?? params.path))
    throw new Error('Pass a filename without a directory.');

  const { base64, contentType } = workingDirectory
    ? await readFromWorkingDirectory({ ...params, workingDirectory })
    : await readApprovedFile(params);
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
    { owner: { type: 'message' }, source: FileSource.ToolResult, visibility: 'private' },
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
