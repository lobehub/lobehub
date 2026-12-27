// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { LocalSystemApiName } from '@lobechat/builtin-tool-local-system';
import { type DeviceControlDeps, executeDeviceRpc } from '@lobechat/device-control';
import type { GatewayHttpClient } from '@lobechat/device-gateway-client';
import { readLocalFile } from '@lobechat/local-file-shell/file';
import {
  getLocalImageMimeType,
  MAX_IMAGE_READ_BYTES,
  readLocalImageFile,
} from '@lobechat/local-file-shell/read-image';
import { LocalSystemExecutionRuntime } from '@lobechat/tool-runtime';
import { FileSource } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readExternalAssetForPublish } from '@/server/services/deviceGateway/projectFiles';

import { type ToolExecutionContext } from '../../types';

const mocks = vi.hoisted(() => ({
  executeToolCall: vi.fn(),
  invokeRpc: vi.fn(),
  quota: vi.fn(),
  upload: vi.fn(),
}));

vi.mock('@/server/services/deviceGateway/authorizedToolCall', () => ({
  executeAuthorizedDeviceToolCall: (_serverDB: unknown, ...args: unknown[]) =>
    mocks.executeToolCall(...args),
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    readExternalAssetForPublish: (params: Parameters<typeof readExternalAssetForPublish>[1]) =>
      readExternalAssetForPublish(
        () => ({ invokeRpc: mocks.invokeRpc }) as unknown as GatewayHttpClient,
        params,
      ),
  },
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    uploadFromBuffer = mocks.upload;
  },
}));
vi.mock('@/business/server/lambda-routers/file', () => ({ businessFileUploadCheck: mocks.quota }));

const { localSystemRuntime } = await import('../localSystem');

/**
 * The device side of a LobeHub-managed `lh connect`: the same runtime and file
 * readers, with no credentials to upload an image with.
 */
const managedDevice = new LocalSystemExecutionRuntime({
  readLocalFile: (params: { path: string }) => {
    const mimeType = getLocalImageMimeType(params.path);
    return mimeType
      ? readLocalImageFile(params, mimeType, { upload: async () => undefined })
      : readLocalFile(params);
  },
} as never);

let dir: string;
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

const readFile = (args: Record<string, unknown>, overrides: Partial<ToolExecutionContext> = {}) =>
  (
    localSystemRuntime.factory({
      activeDeviceId: 'managed-a',
      activeDeviceScope: 'personal',
      serverDB: {} as never,
      toolManifestMap: {},
      userId: 'user-1',
      ...overrides,
    }) as Record<string, (args: any) => Promise<any>>
  )[LocalSystemApiName.readFile](args);

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(path.join(tmpdir(), 'device-image-'));
  await writeFile(path.join(dir, 'cover.jpg'), jpg);
  mocks.executeToolCall.mockImplementation(
    async (_params, toolCall: { apiName: string; arguments: string }) =>
      // As `lh connect` does: the cwd in the args is the server-injected one.
      managedDevice.executeToolCall(toolCall.apiName, JSON.parse(toolCall.arguments), {
        trustArgsCwd: true,
      }),
  );
  mocks.invokeRpc.mockImplementation(async (_address, rpc: { method: string; params: unknown }) => {
    try {
      // Only file RPCs run here; they need no host handlers.
      const deps = {} as DeviceControlDeps;
      return { data: await executeDeviceRpc(rpc.method, rpc.params, deps), success: true };
    } catch (error) {
      return { error: (error as Error).message, success: false };
    }
  });
  mocks.upload.mockResolvedValue({
    fileId: 'file_cover',
    url: 'https://files.example.com/cover.jpg',
  });
});

afterEach(async () => {
  await rm(dir, { force: true, recursive: true });
});

describe('readFile of an image on a device that cannot upload it', () => {
  it('uploads the image from the server so the model can see it', async () => {
    const file = path.join(dir, 'cover.jpg');
    const result = await readFile({ path: file });

    expect(mocks.invokeRpc).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'managed-a' }),
      {
        method: 'readExternalAssetForPublish',
        params: { maxBytes: MAX_IMAGE_READ_BYTES, path: file, workingDirectory: dir },
      },
    );
    // Stored like an exportFile upload: quota-checked, private, out of the library.
    expect(mocks.quota).toHaveBeenCalledWith(
      expect.objectContaining({ actualSize: jpg.length, userId: 'user-1' }),
    );
    expect(mocks.upload).toHaveBeenCalledWith(
      jpg,
      'image/jpeg',
      expect.stringMatching(/^files\/user-1\/.+\/cover\.jpg$/),
      expect.any(Function),
      { ref: { type: 'message' }, source: FileSource.ToolResult, visibility: 'private' },
    );
    expect(result).toMatchObject({ content: '[Image: cover.jpg]', success: true });
    expect(result.state).toMatchObject({
      images: [
        {
          fileId: 'file_cover',
          mediaType: 'image/jpeg',
          url: 'https://files.example.com/cover.jpg',
        },
      ],
      path: file,
    });
    expect(JSON.stringify(result)).not.toContain('upload unavailable');
    expect(JSON.stringify(result)).not.toContain(jpg.toString('base64'));
  });

  it('reads it behind the fence for a share visitor', async () => {
    mocks.invokeRpc.mockResolvedValue({ error: 'not in this test', success: false });
    await readFile(
      { path: path.join(dir, 'cover.jpg') },
      {
        agentShareVisitor: {
          agentId: 'agt_1',
          shareId: 'share-1',
          visitorFence: { deviceId: 'managed-a', sharedPaths: [] },
          visitorUserId: 'visitor',
        },
      },
    );

    expect(mocks.invokeRpc).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({
        method: 'runVisitorFencedRpc',
        params: expect.objectContaining({
          fence: { agentId: 'agt_1', sharedPaths: [], visitorUserId: 'visitor' },
          method: 'readExternalAssetForPublish',
        }),
      }),
    );
  });

  it('reads a relative path from the directory the device resolved it against', async () => {
    const result = await readFile({ path: 'cover.jpg' }, { workingDirectory: dir });

    expect(mocks.invokeRpc).toHaveBeenCalledWith(expect.anything(), {
      method: 'readExternalAssetForPublish',
      params: { maxBytes: MAX_IMAGE_READ_BYTES, path: 'cover.jpg', workingDirectory: dir },
    });
    expect(result.state.images).toHaveLength(1);
  });

  it.each([
    ['a home path', '~/cover.jpg', '~'],
    ['a bare relative path', 'cover.jpg', '.'],
  ])(
    'lets the device resolve %s the way its readFile did when the run has no cwd',
    async (_case, file, base) => {
      const placeholder =
        '[Image: cover.jpg] (upload unavailable — the model cannot view this image)';
      mocks.executeToolCall.mockResolvedValueOnce({
        content: placeholder,
        state: { content: placeholder, fileType: 'image/jpeg', path: file },
        success: true,
      });
      await readFile({ path: file });

      expect(mocks.invokeRpc).toHaveBeenCalledWith(expect.anything(), {
        method: 'readExternalAssetForPublish',
        params: { maxBytes: MAX_IMAGE_READ_BYTES, path: file, workingDirectory: base },
      });
    },
  );

  it('keeps the placeholder when the server cannot read the file either', async () => {
    mocks.invokeRpc.mockResolvedValueOnce({ error: 'DEVICE_OFFLINE', success: false });
    const result = await readFile({ path: path.join(dir, 'cover.jpg') });

    expect(result.content).toContain('upload unavailable');
    expect(result.state.images).toBeUndefined();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('keeps the placeholder when the upload would exceed the storage quota', async () => {
    mocks.quota.mockRejectedValueOnce(new Error('Storage quota exceeded'));
    const result = await readFile({ path: path.join(dir, 'cover.jpg') });

    expect(result.content).toContain('upload unavailable');
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('leaves an image the device uploaded itself alone', async () => {
    mocks.executeToolCall.mockResolvedValueOnce({
      content: '[Image: cover.jpg]',
      state: { images: [{ mediaType: 'image/jpeg', url: 'https://device.example/c.jpg' }] },
      success: true,
    });
    const result = await readFile({ path: path.join(dir, 'cover.jpg') });

    expect(mocks.invokeRpc).not.toHaveBeenCalled();
    expect(result.state.images[0].url).toBe('https://device.example/c.jpg');
  });

  it('does not touch a text read', async () => {
    await writeFile(path.join(dir, 'notes.txt'), '[Image: x] (upload unavailable — fake)');
    const result = await readFile({ path: path.join(dir, 'notes.txt') });

    expect(mocks.invokeRpc).not.toHaveBeenCalled();
    expect(result.content).toContain('fake');
  });
});
