import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../utils/logger';
import { registerFileCommand } from './file';

const { mockTrpcClient } = vi.hoisted(() => ({
  mockTrpcClient: {
    file: {
      checkFileHash: { mutate: vi.fn() },
      createFile: { mutate: vi.fn() },
      getFileItemById: { query: vi.fn() },
      getFiles: { query: vi.fn() },
      getKnowledgeItems: { query: vi.fn() },
      recentFiles: { query: vi.fn() },
      removeFile: { mutate: vi.fn() },
      removeFiles: { mutate: vi.fn() },
      updateFile: { mutate: vi.fn() },
    },
    upload: {
      createS3PreSignedUrl: { mutate: vi.fn() },
    },
  },
}));

const { getTrpcClient: mockGetTrpcClient } = vi.hoisted(() => ({
  getTrpcClient: vi.fn(),
}));

vi.mock('../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
describe('file command', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    mockGetTrpcClient.mockResolvedValue(mockTrpcClient);
    for (const group of [mockTrpcClient.file, mockTrpcClient.upload]) {
      for (const method of Object.values(group)) {
        for (const fn of Object.values(method)) {
          (fn as ReturnType<typeof vi.fn>).mockReset();
        }
      }
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    exitSpy.mockRestore();
    consoleSpy.mockRestore();
  });

  function createProgram() {
    const program = new Command();
    program.exitOverride();
    registerFileCommand(program);
    return program;
  }

  describe('list', () => {
    it('should display files in table format', async () => {
      mockTrpcClient.file.getFiles.query.mockResolvedValue([
        {
          fileType: 'pdf',
          id: 'f1',
          name: 'doc.pdf',
          size: 2048,
          updatedAt: new Date().toISOString(),
        },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'list']);

      expect(consoleSpy).toHaveBeenCalledTimes(2); // header + 1 row
      expect(consoleSpy.mock.calls[0][0]).toContain('ID');
    });

    it('should output JSON when --json flag is used', async () => {
      vi.stubEnv('LOBEHUB_SERVER', 'https://app.lobehub.com');
      vi.stubEnv('LOBEHUB_WORKSPACE_ID', '');
      // A file's own `url` is its storage address, so the page link lands in `appUrl`.
      const items = [{ id: 'f1', name: 'doc.pdf', url: 'https://s3.example.com/doc.pdf' }];
      mockTrpcClient.file.getFiles.query.mockResolvedValue(items);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'list', '--json']);

      expect(consoleSpy).toHaveBeenCalledWith(
        JSON.stringify([{ ...items[0], appUrl: 'https://lobehub.com/resource/file/f1' }], null, 2),
      );
    });

    it('should show message when no files found', async () => {
      mockTrpcClient.file.getFiles.query.mockResolvedValue([]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'list']);

      expect(consoleSpy).toHaveBeenCalledWith('No files found.');
    });

    it('should filter by knowledge base ID', async () => {
      mockTrpcClient.file.getFiles.query.mockResolvedValue([]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'list', '--kb-id', 'kb1']);

      expect(mockTrpcClient.file.getFiles.query).toHaveBeenCalledWith(
        expect.objectContaining({ knowledgeBaseId: 'kb1' }),
      );
    });
  });

  describe('view', () => {
    it('should display file details', async () => {
      mockTrpcClient.file.getFileItemById.query.mockResolvedValue({
        fileType: 'pdf',
        id: 'f1',
        name: 'doc.pdf',
        size: 2048,
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'view', 'f1']);

      expect(mockTrpcClient.file.getFileItemById.query).toHaveBeenCalledWith({ id: 'f1' });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('doc.pdf'));
    });

    it('should exit when not found', async () => {
      mockTrpcClient.file.getFileItemById.query.mockResolvedValue(null);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'view', 'nonexistent']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('not found'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('delete', () => {
    it('should delete a single file with --yes', async () => {
      mockTrpcClient.file.removeFile.mutate.mockResolvedValue({});

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'delete', 'f1', '--yes']);

      expect(mockTrpcClient.file.removeFile.mutate).toHaveBeenCalledWith({ id: 'f1' });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Deleted'));
    });

    it('should delete multiple files with --yes', async () => {
      mockTrpcClient.file.removeFiles.mutate.mockResolvedValue({});

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'delete', 'f1', 'f2', '--yes']);

      expect(mockTrpcClient.file.removeFiles.mutate).toHaveBeenCalledWith({ ids: ['f1', 'f2'] });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Deleted 2'));
    });
  });

  describe('upload', () => {
    it('should print the quota and recovery links when storage is full', async () => {
      const filePath = path.join(os.tmpdir(), `cli-storage-block-${process.pid}.png`);
      fs.writeFileSync(filePath, 'fake');
      const errorSpy = vi.spyOn(log, 'error').mockImplementation(() => {});
      mockTrpcClient.file.checkFileHash.mutate.mockRejectedValue(
        new Error('storage_block:upgrade_required'),
      );
      mockTrpcClient.file.getStorageQuota = {
        query: vi
          .fn()
          .mockResolvedValue({ includedBytes: 1024, remainingBytes: 0, usedBytes: 2048 }),
      };

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'upload', filePath, '--json', 'id,url']);
      fs.rmSync(filePath);

      const line = errorSpy.mock.calls[0][0];
      expect(line).toMatch(/^storage_block:upgrade_required\./);
      expect(line).toContain('0 B of 1.0 KB remaining');
      expect(line).toContain('/settings/plans');
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('should upload file by URL', async () => {
      mockTrpcClient.file.checkFileHash.mutate.mockResolvedValue({ isExist: false });
      mockTrpcClient.file.createFile.mutate.mockResolvedValue({
        id: 'f-new',
        url: 'https://cdn.example.com/f-new',
      });

      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'file',
        'upload',
        'https://example.com/doc.pdf',
        '--hash',
        'abc123',
        '--name',
        'doc.pdf',
      ]);

      expect(mockTrpcClient.file.checkFileHash.mutate).toHaveBeenCalledWith({ hash: 'abc123' });
      expect(mockTrpcClient.file.createFile.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://example.com/doc.pdf',
          name: 'doc.pdf',
          hash: 'abc123',
        }),
      );
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('File created'));
    });

    it('should skip upload when hash exists', async () => {
      mockTrpcClient.file.checkFileHash.mutate.mockResolvedValue({ isExist: true });

      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'file',
        'upload',
        'https://example.com/doc.pdf',
        '--hash',
        'abc123',
      ]);

      expect(mockTrpcClient.file.createFile.mutate).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('already exists'));
    });

    it('should upload a local file passed as a positional argument', async () => {
      const tmpFile = path.join(os.tmpdir(), `lh-upload-${process.pid}.txt`);
      fs.writeFileSync(tmpFile, 'hello world');

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue({ ok: true, status: 200, statusText: 'OK' } as Response);
      mockTrpcClient.file.checkFileHash.mutate.mockResolvedValue({ isExist: false });
      mockTrpcClient.upload.createS3PreSignedUrl.mutate.mockResolvedValue('https://s3/presigned');
      mockTrpcClient.file.createFile.mutate.mockResolvedValue({
        id: 'f-local',
        url: 'files/x.txt',
      });

      try {
        const program = createProgram();
        await program.parseAsync(['node', 'test', 'file', 'upload', tmpFile]);

        expect(mockTrpcClient.upload.createS3PreSignedUrl.mutate).toHaveBeenCalled();
        expect(fetchSpy).toHaveBeenCalledWith(
          'https://s3/presigned',
          expect.objectContaining({
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            method: 'PUT',
          }),
        );
        expect(mockTrpcClient.file.createFile.mutate).toHaveBeenCalledWith(
          expect.objectContaining({
            fileType: 'text/plain; charset=utf-8',
            name: path.basename(tmpFile),
            url: expect.stringContaining('.txt'),
          }),
        );
        expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('File created'));
      } finally {
        fetchSpy.mockRestore();
        fs.rmSync(tmpFile, { force: true });
      }
    });

    it('names the agent of the run it is called in', async () => {
      vi.stubEnv('LOBEHUB_AGENT_ID', 'agt_run');
      const tmpFile = path.join(os.tmpdir(), `lh-upload-run-${process.pid}.txt`);
      fs.writeFileSync(tmpFile, 'hello');
      mockTrpcClient.file.checkFileHash.mutate.mockResolvedValue({ isExist: true, url: 'files/x' });
      mockTrpcClient.file.createFile.mutate.mockResolvedValue({ id: 'f-run' });

      try {
        await createProgram().parseAsync(['node', 'test', 'file', 'upload', tmpFile]);

        expect(mockTrpcClient.file.createFile.mutate).toHaveBeenCalledWith(
          expect.objectContaining({ conversationAgentId: 'agt_run', source: undefined }),
        );
      } finally {
        fs.rmSync(tmpFile, { force: true });
      }
    });

    it('should upload a local file passed via --file', async () => {
      const tmpFile = path.join(os.tmpdir(), `lh-upload-f-${process.pid}.json`);
      fs.writeFileSync(tmpFile, '{}');

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue({ ok: true, status: 200, statusText: 'OK' } as Response);
      mockTrpcClient.file.checkFileHash.mutate.mockResolvedValue({ isExist: false });
      mockTrpcClient.upload.createS3PreSignedUrl.mutate.mockResolvedValue('https://s3/presigned');
      mockTrpcClient.file.createFile.mutate.mockResolvedValue({ id: 'f-json' });

      try {
        const program = createProgram();
        await program.parseAsync(['node', 'test', 'file', 'upload', '--file', tmpFile]);

        expect(mockTrpcClient.file.createFile.mutate).toHaveBeenCalledWith(
          expect.objectContaining({ fileType: 'application/json; charset=utf-8' }),
        );
        expect(fetchSpy).toHaveBeenCalledWith(
          'https://s3/presigned',
          expect.objectContaining({
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            method: 'PUT',
          }),
        );
      } finally {
        fetchSpy.mockRestore();
        fs.rmSync(tmpFile, { force: true });
      }
    });

    it('should skip the S3 upload when the local file hash already exists', async () => {
      const tmpFile = path.join(os.tmpdir(), `lh-upload-dedup-${process.pid}.txt`);
      fs.writeFileSync(tmpFile, 'dedup me');

      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      mockTrpcClient.file.checkFileHash.mutate.mockResolvedValue({
        isExist: true,
        url: 'files/2024-01-01/existing.txt',
      });
      mockTrpcClient.file.createFile.mutate.mockResolvedValue({ id: 'f-dedup' });

      try {
        const program = createProgram();
        await program.parseAsync(['node', 'test', 'file', 'upload', tmpFile]);

        // No pre-sign and no S3 PUT should happen
        expect(mockTrpcClient.upload.createS3PreSignedUrl.mutate).not.toHaveBeenCalled();
        expect(fetchSpy).not.toHaveBeenCalled();
        // The record reuses the existing url
        expect(mockTrpcClient.file.createFile.mutate).toHaveBeenCalledWith(
          expect.objectContaining({ url: 'files/2024-01-01/existing.txt' }),
        );
      } finally {
        fetchSpy.mockRestore();
        fs.rmSync(tmpFile, { force: true });
      }
    });

    it('should error when local file does not exist', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'upload', '-f', '/no/such/file.txt']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('File not found'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('should error when no source is provided', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'upload']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Provide a local file path'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('edit', () => {
    it('should update file parent', async () => {
      mockTrpcClient.file.updateFile.mutate.mockResolvedValue({ success: true });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'edit', 'f1', '--parent-id', 'folder1']);

      expect(mockTrpcClient.file.updateFile.mutate).toHaveBeenCalledWith({
        id: 'f1',
        parentId: 'folder1',
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Updated file'));
    });

    it('should error when no changes specified', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'edit', 'f1']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('No changes'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('kb-items', () => {
    it('should list knowledge items for a file', async () => {
      mockTrpcClient.file.getKnowledgeItems.query.mockResolvedValue({
        items: [{ id: 'ki1', name: 'Item 1', type: 'chunk' }],
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'kb-items', 'f1']);

      expect(mockTrpcClient.file.getKnowledgeItems.query).toHaveBeenCalledWith(
        expect.objectContaining({ fileId: 'f1' }),
      );
      expect(consoleSpy).toHaveBeenCalledTimes(2);
    });

    it('should show empty message', async () => {
      mockTrpcClient.file.getKnowledgeItems.query.mockResolvedValue({ items: [] });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'kb-items', 'f1']);

      expect(consoleSpy).toHaveBeenCalledWith('No knowledge items found.');
    });
  });

  describe('recent', () => {
    it('should list recent files', async () => {
      mockTrpcClient.file.recentFiles.query.mockResolvedValue([
        { fileType: 'pdf', id: 'f1', name: 'doc.pdf', updatedAt: new Date().toISOString() },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'recent']);

      expect(mockTrpcClient.file.recentFiles.query).toHaveBeenCalledWith({ limit: 10 });
      expect(consoleSpy).toHaveBeenCalledTimes(2); // header + 1 row
    });

    it('should show message when no recent files', async () => {
      mockTrpcClient.file.recentFiles.query.mockResolvedValue([]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'file', 'recent']);

      expect(consoleSpy).toHaveBeenCalledWith('No recent files.');
    });
  });
});
