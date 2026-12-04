// @vitest-environment node
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { resolveSkillsManifest, SkillsIdentifier } from '@lobechat/builtin-tool-skills';
import type { LobeToolManifest } from '@lobechat/context-engine';
import { readFileForExport } from '@lobechat/device-control/file-preview';
import type { GatewayHttpClient } from '@lobechat/device-gateway-client';
import { filesPrompts } from '@lobechat/prompts';
import type { DeviceFileExportParams } from '@lobechat/types';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isPathWithinRoot } from '@/server/services/deviceGateway/paths';
import { readFileForExport as gatewayRead } from '@/server/services/deviceGateway/projectFiles';

import type { ToolExecutionContext } from '../types';
import { skillsRuntime } from './skills';

const mocks = vi.hoisted(() => ({
  invokeRpc: vi.fn(),
  findDevice: vi.fn(),
  findPersonal: vi.fn(),
  devicePool: vi.fn<() => Promise<string | undefined>>(),
  upload: vi.fn(),
  quota: vi.fn(),
}));

vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findWorkspaceDeviceById = mocks.findDevice;
    findPersonalByDeviceId = mocks.findPersonal;
  },
}));
vi.mock('@/server/services/deviceGateway', () => ({
  isPathWithinRoot,
  deviceGateway: {
    readFileForExport: (params: Parameters<typeof gatewayRead>[1]) =>
      gatewayRead(() => ({ invokeRpc: mocks.invokeRpc }) as unknown as GatewayHttpClient, params),
  },
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    uploadFromBuffer = mocks.upload;
  },
}));
vi.mock('@/business/server/lambda-routers/file', () => ({ businessFileUploadCheck: mocks.quota }));
vi.mock('./librarySkillGate', () => ({ readSkillUserSettings: async () => ({}) }));
vi.mock('./skillActivation', () => ({
  resolveSkillActivationResources: async () => ({
    resolveDeviceWorkspaceId: mocks.devicePool,
    workspaceId: 'ws',
  }),
}));
vi.mock('@/server/services/sandbox', () => ({ resolveSandboxSessionConfig: async () => ({}) }));
vi.mock('./sandboxMarket', () => ({ createSandboxMarketService: () => ({}) }));

let root: string;
const runtime = (overrides: Partial<ToolExecutionContext> = {}) =>
  skillsRuntime.factory({
    activeDeviceId: 'selected-device',
    serverDB: {} as never,
    topicId: 'topic',
    userId: 'user',
    toolManifestMap: {
      [SkillsIdentifier]: resolveSkillsManifest({ executionEnv: 'device' }) as LobeToolManifest,
    },
    workingDirectory: root,
    workspaceId: 'ws',
    ...overrides,
  });

describe('file delivery from the selected device', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    root = await mkdtemp(path.join(tmpdir(), 'device-export-'));
    mocks.invokeRpc.mockImplementation(
      async (_address, rpc: { method: string; params: DeviceFileExportParams }) => {
        if (rpc.method !== 'readFileForExport') throw new Error('Unexpected device RPC');
        return { data: await readFileForExport(rpc.params), success: true };
      },
    );
    mocks.findDevice.mockResolvedValue({ defaultCwd: root });
    mocks.devicePool.mockResolvedValue('ws');
    mocks.upload.mockResolvedValue({
      fileId: 'file_report',
      url: 'https://chat.example/f/file_report',
    });
  });
  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it('processes the original attachment and reopens the unchanged export bytes from the reply URL', async () => {
    const original = new ExcelJS.Workbook();
    original.addWorksheet('Inputs').getCell('A1').value = 21;
    original.addWorksheet('Keep').getCell('B2').value = { formula: 'Inputs!A1' };
    const originalBytes = Buffer.from(await original.xlsx.writeBuffer());
    const server = createServer((req, res) => {
      if (req.url === '/f/input') res.writeHead(302, { location: '/storage/input' }).end();
      else if (req.url === '/storage/input') res.end(originalBytes);
      else if (req.url === '/f/file_report' && mocks.upload.mock.calls.length)
        res.end(mocks.upload.mock.calls[0][0]);
      else res.writeHead(404).end();
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const prompt = filesPrompts({
        fileList: [
          {
            content: 'Preview only',
            fileType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            id: 'input',
            name: 'input.xlsx',
            size: originalBytes.length,
            url: `${origin}/f/input`,
          },
        ],
      });
      expect(prompt).not.toContain(originalBytes.toString('base64'));
      const attachmentUrl = /<file [^>]*url="([^"]+)"/.exec(prompt)![1];
      const inputPath = path.join(root, 'input.xlsx');
      await writeFile(inputPath, Buffer.from(await (await fetch(attachmentUrl)).arrayBuffer()));
      const edited = new ExcelJS.Workbook();
      await edited.xlsx.readFile(inputPath);
      edited.addWorksheet('Totals').getCell('A1').value =
        Number(edited.getWorksheet('Inputs')!.getCell('A1').value) * 2;
      await edited.xlsx.writeFile(path.join(root, 'result.xlsx'));
      mocks.upload.mockResolvedValueOnce({ fileId: 'file_report', url: `${origin}/f/file_report` });
      const result = await (
        await runtime()
      ).exportFile({
        filename: 'result.xlsx',
        path: './result.xlsx',
        deviceId: 'wrong',
        workingDirectory: '/',
      });

      expect(result.success).toBe(true);
      expect(mocks.invokeRpc).toHaveBeenCalledWith(
        { deviceId: 'selected-device', timeout: 30_000, userId: 'user', workspaceId: 'ws' },
        {
          method: 'readFileForExport',
          params: {
            approvedRoot: root,
            path: path.join(root, 'result.xlsx'),
            workingDirectory: root,
          },
        },
      );
      const replyUrl = /Download URL: (\S+)/.exec(result.content!)![1];
      const downloaded = await (await fetch(replyUrl)).arrayBuffer();
      expect(Buffer.from(downloaded)).toEqual(await readFile(path.join(root, 'result.xlsx')));
      expect(result.state).toMatchObject({ fileId: 'file_report', size: downloaded.byteLength });
      expect(JSON.stringify(result)).not.toContain(Buffer.from(downloaded).toString('base64'));
      const reopened = new ExcelJS.Workbook();
      await reopened.xlsx.load(downloaded);
      expect(reopened.getWorksheet('Totals')!.getCell('A1').value).toBe(42);
      expect(reopened.getWorksheet('Keep')!.getCell('B2').formula).toBe('Inputs!A1');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it.each([
    'outside path',
    'filename traversal',
    'unshared device',
    'share visitor',
    'unapproved manifest',
  ])('refuses %s before reading the device', async (reason) => {
    if (reason === 'unshared device') mocks.findDevice.mockResolvedValue(undefined);
    const overrides =
      reason === 'share visitor'
        ? {
            agentShareVisitor: { agentId: 'owner-agent', shareId: 'share', visitorUserId: 'guest' },
          }
        : reason === 'unapproved manifest'
          ? { toolManifestMap: {} }
          : {};
    const result = await (
      await runtime(overrides)
    ).exportFile({
      filename: reason === 'filename traversal' ? '../leak.xlsx' : 'out.xlsx',
      path: reason === 'outside path' ? '../outside.xlsx' : 'out.xlsx',
    });
    expect(result.success).toBe(false);
    expect(mocks.invokeRpc).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('says a run without a working directory cannot export any path', async () => {
    const result = await (
      await runtime({ workingDirectory: undefined })
    ).exportFile({ filename: 'out.jpg', path: '/home/agent/render/out.jpg' });
    expect(result.success).toBe(false);
    expect(result.content).toContain('no working directory');
    expect(result.content).toContain('another path will not help');
    expect(mocks.invokeRpc).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('names the working directory a file outside it must be copied into', async () => {
    const result = await (
      await runtime()
    ).exportFile({ filename: 'out.jpg', path: '/home/agent/.lobehub/skills/extracted/x/out.jpg' });
    expect(result.success).toBe(false);
    expect(result.content).toContain(`outside the working directory (${root})`);
    expect(mocks.invokeRpc).not.toHaveBeenCalled();
  });

  it('does not upload a symlink outside the selected root', async () => {
    await symlink(process.execPath, path.join(root, 'outside'));
    const result = await (await runtime()).exportFile({ filename: 'out.xlsx', path: 'outside' });
    expect(result.success).toBe(false);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('reads a workspace run’s personal device from the personal pool but charges its workspace', async () => {
    mocks.devicePool.mockResolvedValueOnce(undefined);
    mocks.findPersonal.mockResolvedValueOnce({ defaultCwd: root });
    const cwd = await mkdtemp(path.join(root, 'selected-'));
    await writeFile(path.join(cwd, 'out.csv'), 'data');
    const result = await (
      await runtime({ workingDirectory: cwd })
    ).exportFile({ filename: 'out.csv', path: 'out.csv' });
    expect(result.success).toBe(true);
    expect(mocks.findDevice).not.toHaveBeenCalled();
    expect(mocks.invokeRpc).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: undefined }),
      {
        method: 'readFileForExport',
        params: { approvedRoot: root, path: path.join(cwd, 'out.csv'), workingDirectory: cwd },
      },
    );
    expect(mocks.quota).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user', workspaceId: 'ws' }),
    );
  });

  it('does not redirect a device export to the sandbox after losing the device binding', async () => {
    const result = await (
      await runtime({ activeDeviceId: undefined })
    ).exportFile({ filename: 'out.xlsx', path: 'out.xlsx' });
    expect(result.content).toContain('selected device is not available');
    expect(mocks.invokeRpc).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('does not retry with an unchecked preview on an older device', async () => {
    mocks.invokeRpc.mockResolvedValueOnce({
      error: 'Unknown device RPC method: readFileForExport',
      success: false,
    });
    const result = await (await runtime()).exportFile({ filename: 'out.xlsx', path: 'out.xlsx' });
    expect(result.success).toBe(false);
    expect(mocks.invokeRpc).toHaveBeenCalledTimes(1);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('refuses an export over quota before writing to storage', async () => {
    await writeFile(path.join(root, 'out.csv'), 'a,b');
    mocks.quota.mockRejectedValueOnce(new Error('Quota exceeded'));
    const result = await (await runtime()).exportFile({ filename: 'out.csv', path: 'out.csv' });
    expect(result.success).toBe(false);
    expect(result.content).toContain('Quota exceeded');
    expect(mocks.upload).not.toHaveBeenCalled();
  });
});
