import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FileService } from '@/server/services/file';
import type { MarketService } from '@/server/services/market';

import { SandboxMiddlewareService } from '../service';
import type { SandboxProvider } from '../types';

const provider = (): SandboxProvider => ({
  capabilities: {
    backgroundCommands: true,
    exportFile: true,
    files: true,
    languages: ['python'],
    persistentSession: true,
    shell: true,
    skillScripts: true,
  },
  callTool: vi.fn(),
  exportFileToUploadUrl: vi.fn(async () => ({ result: {}, success: true })),
  kind: 'onlyboxes',
});

const fileServiceWith = (createFileRecord: FileService['createFileRecord']) =>
  ({
    createFileRecord: vi.fn(createFileRecord),
    createPreSignedUpload: vi.fn(async () => ({ headers: {}, url: 'https://u.example/put' })),
    getFileMetadata: vi.fn(async () => ({ contentLength: 3, contentType: 'text/csv' })),
  }) as unknown as FileService;

const serviceWith = (fileService: FileService) =>
  new SandboxMiddlewareService(provider(), {
    fileService,
    marketService: {} as MarketService,
    topicId: 'topic-1',
    userId: 'user-1',
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SandboxMiddlewareService.exportAndUploadFile file name', () => {
  it.each([undefined, null, '', '   '])(
    'names the record after the exported path when the filename is %j',
    async (filename) => {
      const fileService = fileServiceWith(async () => ({ fileId: 'file-1', url: '/f/file-1' }));

      const result = await serviceWith(fileService).exportAndUploadFile(
        '/workspace/out/report.csv',
        filename as unknown as string,
      );

      expect(result).toMatchObject({ filename: 'report.csv', success: true });
      expect(fileService.createFileRecord).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'report.csv' }),
      );
      expect(fileService.createPreSignedUpload).toHaveBeenCalledWith(
        expect.stringMatching(/-report\.csv$/),
      );
    },
  );

  it('logs a failed record write with the topic and error code, not its message', async () => {
    const error = Object.assign(new Error('Failed query: insert into "files" params: secret.csv'), {
      cause: Object.assign(new Error('null value in column "name"'), { code: '23502' }),
      name: 'DrizzleQueryError',
    });
    const fileService = fileServiceWith(async () => {
      throw error;
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await serviceWith(fileService).exportAndUploadFile(
      '/workspace/secret.csv',
      'secret.csv',
    );

    expect(result.success).toBe(false);
    expect(consoleError).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(consoleError.mock.calls[0]);
    expect(logged).toContain('topic-1');
    expect(logged).toContain('DrizzleQueryError');
    expect(logged).toContain('23502');
    expect(logged).not.toContain('secret');
  });
});
