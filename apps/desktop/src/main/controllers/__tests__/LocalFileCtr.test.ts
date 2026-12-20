import path from 'node:path';

import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type App } from '@/core/App';

import LocalFileCtr from '../LocalFileCtr';

const createFileStats = (isDirectory: boolean, size: number) => ({
  isDirectory: () => isDirectory,
  birthtime: new Date('2024-01-01'),
  mtime: new Date('2024-01-15'),
  atime: new Date('2024-01-20'),
  size,
});

const createEditFileInput = () => ({
  file_path: '/test/file.txt',
  old_string: 'Hello',
  new_string: 'Hi',
  replace_all: false,
});

const { getProjectFileIndexMock, ipcMainHandleMock, fetchMock } = vi.hoisted(() => ({
  getProjectFileIndexMock: vi.fn(),
  ipcMainHandleMock: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock('@/utils/net-fetch', () => ({
  netFetch: fetchMock,
}));

vi.mock('@lobechat/device-control/project-file-index', () => ({
  defaultGetProjectFileIndex: getProjectFileIndexMock,
}));

// Mock file-loaders
vi.mock('@lobechat/file-loaders', () => ({
  loadFile: vi.fn(),
  SYSTEM_FILES_TO_IGNORE: ['.DS_Store', 'Thumbs.db', '$RECYCLE.BIN'],
}));

// Mock electron
vi.mock('electron', () => ({
  ipcMain: {
    handle: ipcMainHandleMock,
  },
  shell: {
    openPath: vi.fn(),
    showItemInFolder: vi.fn(),
    trashItem: vi.fn(),
  },
}));

// Mock node:fs/promises and node:fs
vi.mock('node:fs/promises', () => ({
  access: vi.fn(),
  chmod: vi.fn(),
  cp: vi.fn(),
  lstat: vi.fn(),
  mkdir: vi.fn(),
  open: vi.fn(),
  readFile: vi.fn(),
  readdir: vi.fn(),
  realpath: vi.fn(),
  rename: vi.fn(),
  rm: vi.fn(),
  stat: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock('node:fs', () => ({
  Stats: class Stats {},
  constants: {
    F_OK: 0,
  },
  stat: vi.fn(),
  readdir: vi.fn(),
  rename: vi.fn(),
  access: vi.fn(),
  writeFile: vi.fn(),
  readFile: vi.fn(),
}));

// Mock FileSearchService
const mockSearchService = {
  search: vi.fn(),
  glob: vi.fn(),
};

// Mock ContentSearchService
const mockContentSearchService = {
  grep: vi.fn(),
  astGrep: vi.fn(),
  checkToolAvailable: vi.fn(),
};

const mockLocalFileProtocolManager = {
  approveIndexedProjectRoot: vi.fn(),
  approveProjectRootFromScope: vi.fn(),
  createPreviewUrl: vi.fn(),
  copyExternalFileForPublish: vi.fn(),
  readExternalFileForPublish: vi.fn(),
  readPreviewFile: vi.fn(),
};

// Mock makeSureDirExist
vi.mock('@/utils/file-system', () => ({
  makeSureDirExist: vi.fn(),
}));

const mockApp = {
  appStoragePath: '/mock/app/storage',
  getService: vi.fn((ServiceClass: any) => {
    // Return different mock based on service class name
    if (ServiceClass?.name === 'ContentSearchService') {
      return mockContentSearchService;
    }
    return mockSearchService;
  }),
  localFileProtocolManager: mockLocalFileProtocolManager,
  binaryManager: {
    getBestTool: vi.fn(() => null), // No external tools available, use Node.js fallback
  },
} as unknown as App;

describe('LocalFileCtr', () => {
  let localFileCtr: LocalFileCtr;
  let mockShell: any;
  let mockFsPromises: any;
  const closeTemp = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();

    // Import mocks
    mockShell = (await import('electron')).shell;
    mockFsPromises = await import('node:fs/promises');
    vi.mocked(mockFsPromises.open).mockImplementation(async (file: string, flags: string) => {
      if (flags !== 'wx') throw new Error('Expected exclusive creation of the temporary file');
      return {
        close: closeTemp,
        writeFile: (data: string, encoding: string) =>
          mockFsPromises.writeFile(file, data, encoding),
      };
    });

    localFileCtr = new LocalFileCtr(mockApp);
  });

  /**
   * Back the fs mock with an in-memory disk. editLocalFile / writeLocalFile
   * write a sibling temp file, rename it over the target and read the target
   * back before reporting success, so a write has to be visible to later reads.
   * Returns the disk so a test can assert what actually landed at a path.
   */
  const useDisk = (files: Record<string, string> = {}) => {
    const disk = new Map(Object.entries(files));
    vi.mocked(mockFsPromises.readFile).mockImplementation(async (filePath: string) => {
      if (!disk.has(filePath)) throw new Error(`ENOENT: ${filePath}`);
      return disk.get(filePath);
    });
    vi.mocked(mockFsPromises.writeFile).mockImplementation(
      async (filePath: string, content: string) => {
        disk.set(filePath, content);
      },
    );
    vi.mocked(mockFsPromises.rename).mockImplementation(async (from: string, to: string) => {
      disk.set(to, disk.get(from)!);
      disk.delete(from);
    });
    return disk;
  };

  afterEach(() => {
    // clearAllMocks keeps implementations; drop the disk and the per-test
    // existence probes so they cannot leak into later tests.
    for (const fn of [
      'readFile',
      'writeFile',
      'rename',
      'lstat',
      'cp',
      'mkdir',
      'open',
      'rm',
    ] as const) {
      vi.mocked(mockFsPromises[fn]).mockReset();
    }
  });

  describe('handleOpenLocalFile', () => {
    it('should open file successfully', async () => {
      vi.mocked(mockShell.openPath).mockResolvedValue('');

      const result = await localFileCtr.handleOpenLocalFile({ path: '/test/file.txt' });

      expect(result).toEqual({ success: true });
      expect(mockShell.openPath).toHaveBeenCalledWith('/test/file.txt');
    });

    it('should return error when opening file fails', async () => {
      const error = new Error('Failed to open');
      vi.mocked(mockShell.openPath).mockRejectedValue(error);

      const result = await localFileCtr.handleOpenLocalFile({ path: '/test/file.txt' });

      expect(result).toEqual({ success: false, error: 'Failed to open' });
    });

    it('should expand a leading ~ to the user home directory', async () => {
      const os = await import('node:os');
      vi.mocked(mockShell.openPath).mockResolvedValue('');

      const result = await localFileCtr.handleOpenLocalFile({ path: '~/git/work/file.txt' });

      expect(result).toEqual({ success: true });
      expect(mockShell.openPath).toHaveBeenCalledWith(path.join(os.homedir(), 'git/work/file.txt'));
    });
  });

  describe('handleOpenLocalFolder', () => {
    it('should open directory when isDirectory is true', async () => {
      vi.mocked(mockShell.openPath).mockResolvedValue('');

      const result = await localFileCtr.handleOpenLocalFolder({
        path: '/test/folder',
        isDirectory: true,
      });

      expect(result).toEqual({ success: true });
      expect(mockShell.openPath).toHaveBeenCalledWith('/test/folder');
    });

    it('should expand a leading ~ when opening a directory', async () => {
      const os = await import('node:os');
      vi.mocked(mockShell.openPath).mockResolvedValue('');

      const result = await localFileCtr.handleOpenLocalFolder({
        path: '~/git/work',
        isDirectory: true,
      });

      expect(result).toEqual({ success: true });
      expect(mockShell.openPath).toHaveBeenCalledWith(path.join(os.homedir(), 'git/work'));
    });

    it('should reveal and select the file when isDirectory is false', async () => {
      const result = await localFileCtr.handleOpenLocalFolder({
        path: '/test/folder/file.txt',
        isDirectory: false,
      });

      expect(result).toEqual({ success: true });
      expect(mockShell.showItemInFolder).toHaveBeenCalledWith('/test/folder/file.txt');
      expect(mockShell.openPath).not.toHaveBeenCalled();
    });

    it('should expand a leading ~ when revealing a file', async () => {
      const os = await import('node:os');

      const result = await localFileCtr.handleOpenLocalFolder({
        path: '~/git/work/file.txt',
        isDirectory: false,
      });

      expect(result).toEqual({ success: true });
      expect(mockShell.showItemInFolder).toHaveBeenCalledWith(
        path.join(os.homedir(), 'git/work/file.txt'),
      );
    });

    it('should return error when opening folder fails', async () => {
      const error = new Error('Failed to open folder');
      vi.mocked(mockShell.openPath).mockRejectedValue(error);

      const result = await localFileCtr.handleOpenLocalFolder({
        path: '/test/folder',
        isDirectory: true,
      });

      expect(result).toEqual({ success: false, error: 'Failed to open folder' });
    });
  });

  // readFile / readFiles e2e tests live in LocalFileCtr.readFile.test.ts so
  // they exercise real fs + file-loaders without fighting the heavy mocks
  // this suite needs for execa-driven tools, electron, and the like.

  describe('getLocalFilePreviewUrl', () => {
    it('should return a main-issued preview URL for an approved workspace file', async () => {
      mockLocalFileProtocolManager.createPreviewUrl.mockResolvedValue(
        'localfile://file/workspace/app.ts?token=abc',
      );

      const result = await localFileCtr.getLocalFilePreviewUrl({
        path: '/workspace/app.ts',
        workingDirectory: '/workspace',
      });

      expect(mockLocalFileProtocolManager.createPreviewUrl).toHaveBeenCalledWith({
        accept: undefined,
        allowExternalFile: undefined,
        filePath: '/workspace/app.ts',
        workspaceRoot: '/workspace',
      });
      expect(result).toEqual({
        success: true,
        url: 'localfile://file/workspace/app.ts?token=abc',
      });
    });

    it('should reject preview URL creation outside an approved workspace', async () => {
      mockLocalFileProtocolManager.createPreviewUrl.mockResolvedValue(null);

      const result = await localFileCtr.getLocalFilePreviewUrl({
        path: '/Users/alice/.ssh/id_rsa',
        workingDirectory: '/workspace',
      });

      expect(result).toEqual({
        code: 'forbidden',
        error: 'File is outside the approved workspace',
        success: false,
      });
    });

    it('marks a file that vanished before its preview URL exists as not found', async () => {
      mockLocalFileProtocolManager.createPreviewUrl.mockRejectedValue(
        Object.assign(
          new Error("ENOENT: no such file or directory, realpath '/workspace/gone.md'"),
          {
            code: 'ENOENT',
          },
        ),
      );

      const result = await localFileCtr.getLocalFilePreviewUrl({
        path: '/workspace/gone.md',
        workingDirectory: '/workspace',
      });

      expect(result).toMatchObject({ code: 'not_found', success: false });
    });

    it('should forward image-only preview URL constraints', async () => {
      mockLocalFileProtocolManager.createPreviewUrl.mockResolvedValue(
        'localfile://file/workspace/image.png?token=abc',
      );

      const result = await localFileCtr.getLocalFilePreviewUrl({
        accept: 'image',
        path: '/workspace/image.png',
        workingDirectory: '/workspace',
      });

      expect(mockLocalFileProtocolManager.createPreviewUrl).toHaveBeenCalledWith({
        accept: 'image',
        allowExternalFile: undefined,
        filePath: '/workspace/image.png',
        workspaceRoot: '/workspace',
      });
      expect(result).toEqual({
        success: true,
        url: 'localfile://file/workspace/image.png?token=abc',
      });
    });

    it('should request a workspace-scoped resource session for HTML preview', async () => {
      mockLocalFileProtocolManager.createPreviewUrl.mockResolvedValue(
        'localfile://preview-session/pages/index.html',
      );

      const result = await localFileCtr.getLocalFilePreviewUrl({
        path: '/workspace/pages/index.html',
        resourceScope: 'workspace',
        workingDirectory: '/workspace',
      });

      expect(mockLocalFileProtocolManager.createPreviewUrl).toHaveBeenCalledWith({
        accept: undefined,
        allowExternalFile: undefined,
        filePath: '/workspace/pages/index.html',
        resourceScope: 'workspace',
        workspaceRoot: '/workspace',
      });
      expect(result).toEqual({
        success: true,
        url: 'localfile://preview-session/pages/index.html',
      });
    });

    it('should forward user-approved external preview URL access', async () => {
      mockLocalFileProtocolManager.createPreviewUrl.mockResolvedValue(
        'localfile://file/tmp/worktree-switcher-demo.html?token=abc',
      );

      const result = await localFileCtr.getLocalFilePreviewUrl({
        allowExternalFile: true,
        path: '/tmp/worktree-switcher-demo.html',
        workingDirectory: '/tmp',
      });

      expect(mockLocalFileProtocolManager.createPreviewUrl).toHaveBeenCalledWith({
        allowExternalFile: true,
        accept: undefined,
        filePath: '/tmp/worktree-switcher-demo.html',
        workspaceRoot: '/tmp',
      });
      expect(result).toEqual({
        success: true,
        url: 'localfile://file/tmp/worktree-switcher-demo.html?token=abc',
      });
    });
  });

  describe('external publish asset channels', () => {
    it('creates a URL with external access only on the publish-scoped IPC method', async () => {
      mockLocalFileProtocolManager.createPreviewUrl.mockResolvedValue(
        'localfile://publish/outside.css?token=abc',
      );

      const result = await localFileCtr.getExternalAssetForPublishUrl({
        path: '/outside/app.css',
        workingDirectory: '/workspace',
      });

      expect(mockLocalFileProtocolManager.createPreviewUrl).toHaveBeenCalledWith({
        allowExternalFile: true,
        filePath: '/outside/app.css',
        persistExternalApproval: false,
        workspaceRoot: '/workspace',
      });
      expect(result).toEqual({
        success: true,
        url: 'localfile://publish/outside.css?token=abc',
      });
    });

    it('returns raw bytes for the publish-scoped device RPC handler', async () => {
      mockLocalFileProtocolManager.readExternalFileForPublish.mockResolvedValue({
        buffer: Buffer.from([1, 2, 3]),
        contentType: 'image/png',
        realPath: '/outside/image.png',
      });

      const result = await localFileCtr.readExternalAssetForPublish({
        path: '/outside/image.png',
        workingDirectory: '/workspace',
      });

      expect(mockLocalFileProtocolManager.readExternalFileForPublish).toHaveBeenCalledWith({
        filePath: '/outside/image.png',
        workspaceRoot: '/workspace',
      });
      expect(result).toEqual({
        base64: 'AQID',
        contentType: 'image/png',
        success: true,
      });
    });

    it('passes the caller’s byte limit to the read', async () => {
      mockLocalFileProtocolManager.readExternalFileForPublish.mockResolvedValue(null);

      await localFileCtr.readExternalAssetForPublish({
        maxBytes: 20,
        path: '/outside/report.zip',
        workingDirectory: '/outside',
      });

      expect(mockLocalFileProtocolManager.readExternalFileForPublish).toHaveBeenCalledWith({
        filePath: '/outside/report.zip',
        maxBytes: 20,
        workspaceRoot: '/outside',
      });
    });
  });

  describe('copyAssetForPublish', () => {
    it('copies through the protocol manager gate', async () => {
      mockLocalFileProtocolManager.copyExternalFileForPublish.mockResolvedValue(true);

      const result = await localFileCtr.copyAssetForPublish({
        from: '/outside/image.png',
        to: '/workspace/.lobe-artifacts/site/image.png',
        workingDirectory: '/workspace',
      });

      expect(mockLocalFileProtocolManager.copyExternalFileForPublish).toHaveBeenCalledWith({
        filePath: '/outside/image.png',
        targetPath: '/workspace/.lobe-artifacts/site/image.png',
        workspaceRoot: '/workspace',
      });
      expect(result).toEqual({ success: true });
    });

    it('reports a refused copy as a failure', async () => {
      mockLocalFileProtocolManager.copyExternalFileForPublish.mockResolvedValue(false);

      const result = await localFileCtr.copyAssetForPublish({
        from: '/outside/image.png',
        to: '/elsewhere/image.png',
        workingDirectory: '/workspace',
      });

      expect(result.success).toBe(false);
    });
  });

  describe('getLocalFilePreview', () => {
    it('should return text preview content for an approved workspace file', async () => {
      mockLocalFileProtocolManager.readPreviewFile.mockResolvedValue({
        buffer: Buffer.from('const value = 1;'),
        contentType: 'text/plain; charset=utf-8',
        realPath: '/workspace/app.ts',
      });

      const result = await localFileCtr.getLocalFilePreview({
        path: '/workspace/app.ts',
        workingDirectory: '/workspace',
      });

      expect(mockLocalFileProtocolManager.readPreviewFile).toHaveBeenCalledWith({
        accept: undefined,
        allowExternalFile: undefined,
        filePath: '/workspace/app.ts',
        workspaceRoot: '/workspace',
      });
      expect(result).toEqual({
        preview: {
          content: 'const value = 1;',
          contentType: 'text/plain',
          type: 'text',
        },
        success: true,
      });
    });

    it('should reject preview payload creation outside an approved workspace', async () => {
      mockLocalFileProtocolManager.readPreviewFile.mockResolvedValue(null);

      const result = await localFileCtr.getLocalFilePreview({
        path: '/Users/alice/.ssh/id_rsa',
        workingDirectory: '/workspace',
      });

      expect(result).toEqual({
        code: 'forbidden',
        error: 'File is outside the approved workspace',
        success: false,
      });
    });

    it('should forward image-only preview read constraints', async () => {
      mockLocalFileProtocolManager.readPreviewFile.mockResolvedValue({
        buffer: Buffer.from('image-bytes'),
        contentType: 'image/png',
        realPath: '/workspace/image.png',
      });

      const result = await localFileCtr.getLocalFilePreview({
        accept: 'image',
        path: '/workspace/image.png',
        workingDirectory: '/workspace',
      });

      expect(mockLocalFileProtocolManager.readPreviewFile).toHaveBeenCalledWith({
        accept: 'image',
        allowExternalFile: undefined,
        filePath: '/workspace/image.png',
        workspaceRoot: '/workspace',
      });
      expect(result).toEqual({
        preview: {
          base64: Buffer.from('image-bytes').toString('base64'),
          contentType: 'image/png',
          type: 'image',
        },
        success: true,
      });
    });

    it('should return binary document previews as base64', async () => {
      mockLocalFileProtocolManager.readPreviewFile.mockResolvedValue({
        buffer: Buffer.from('docx-bytes'),
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        realPath: '/workspace/report.docx',
      });

      const result = await localFileCtr.getLocalFilePreview({
        path: '/workspace/report.docx',
        workingDirectory: '/workspace',
      });

      expect(result).toEqual({
        preview: {
          base64: Buffer.from('docx-bytes').toString('base64'),
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          type: 'document',
        },
        success: true,
      });
    });

    it('should fall back to the content-less pdf variant for oversized documents', async () => {
      mockLocalFileProtocolManager.readPreviewFile.mockResolvedValue({
        buffer: Buffer.alloc(20 * 1024 * 1024 + 1),
        contentType: 'application/pdf',
        realPath: '/workspace/huge.pdf',
      });

      const result = await localFileCtr.getLocalFilePreview({
        path: '/workspace/huge.pdf',
        workingDirectory: '/workspace',
      });

      expect(result).toEqual({
        preview: { contentType: 'application/pdf', type: 'pdf' },
        success: true,
      });
    });

    it('should serialize short-circuited oversized reads as content-less fallbacks', async () => {
      // The protocol manager returns an empty buffer with `oversized` when it
      // skipped the read; the serializer must NOT treat it as a real document.
      mockLocalFileProtocolManager.readPreviewFile.mockResolvedValue({
        buffer: Buffer.alloc(0),
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        oversized: true,
        realPath: '/workspace/huge.docx',
      });

      const result = await localFileCtr.getLocalFilePreview({
        path: '/workspace/huge.docx',
        workingDirectory: '/workspace',
      });

      expect(result).toEqual({
        preview: {
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          type: 'binary',
        },
        success: true,
      });
    });

    it('should forward user-approved external preview reads', async () => {
      mockLocalFileProtocolManager.readPreviewFile.mockResolvedValue({
        buffer: Buffer.from('<h1>Demo</h1>'),
        contentType: 'text/html',
        realPath: '/tmp/worktree-switcher-demo.html',
      });

      const result = await localFileCtr.getLocalFilePreview({
        allowExternalFile: true,
        path: '/tmp/worktree-switcher-demo.html',
        workingDirectory: '/tmp',
      });

      expect(mockLocalFileProtocolManager.readPreviewFile).toHaveBeenCalledWith({
        allowExternalFile: true,
        accept: undefined,
        filePath: '/tmp/worktree-switcher-demo.html',
        workspaceRoot: '/tmp',
      });
      expect(result).toEqual({
        preview: {
          content: '<h1>Demo</h1>',
          contentType: 'text/html',
          type: 'text',
        },
        success: true,
      });
    });
  });

  describe('handleWriteFile', () => {
    it('should write file successfully', async () => {
      vi.mocked(mockFsPromises.mkdir).mockResolvedValue(undefined);
      const disk = useDisk();

      const result = await localFileCtr.handleWriteFile({
        path: '/test/file.txt',
        content: 'test content',
      });

      expect(result).toEqual({ success: true });
      expect(disk.get('/test/file.txt')).toBe('test content');
      expect(closeTemp).toHaveBeenCalledOnce();
      expect(closeTemp).toHaveBeenCalledBefore(mockFsPromises.rename);
    });

    it('does not remove somebody else’s temporary file when exclusive creation fails', async () => {
      vi.mocked(mockFsPromises.open).mockRejectedValueOnce(
        Object.assign(new Error('Already exists'), { code: 'EEXIST' }),
      );
      const result = await localFileCtr.handleWriteFile({
        content: 'test content',
        path: '/test/file.txt',
      });
      expect(result.success).toBe(false);
      expect(mockFsPromises.open).toHaveBeenCalledWith(
        expect.stringMatching(/^\/test\/\.file\.txt\.[a-f0-9]+\.tmp$/),
        'wx',
      );
      expect(closeTemp).not.toHaveBeenCalled();
      expect(mockFsPromises.rm).not.toHaveBeenCalled();
      expect(mockFsPromises.rename).not.toHaveBeenCalled();
      expect(mockFsPromises.writeFile).not.toHaveBeenCalled();
    });

    it('should return error when path is empty', async () => {
      const result = await localFileCtr.handleWriteFile({
        path: '',
        content: 'test content',
      });

      expect(result).toEqual({ success: false, error: 'Path cannot be empty' });
    });

    it('should return error when content is undefined', async () => {
      const result = await localFileCtr.handleWriteFile({
        path: '/test/file.txt',
        content: undefined as any,
      });

      expect(result).toEqual({ success: false, error: 'Content cannot be empty' });
    });

    it('should handle write error', async () => {
      vi.mocked(mockFsPromises.mkdir).mockResolvedValue(undefined);
      vi.mocked(mockFsPromises.writeFile).mockRejectedValue(new Error('Write failed'));

      const result = await localFileCtr.handleWriteFile({
        path: '/test/file.txt',
        content: 'test content',
      });

      expect(result).toEqual({ success: false, error: 'Failed to write file: Write failed' });
    });
  });

  describe('handleMoveFiles', () => {
    it('should refuse to move onto an existing entry', async () => {
      vi.mocked(mockFsPromises.access).mockResolvedValue(undefined);
      vi.mocked(mockFsPromises.lstat).mockImplementation(async (target: string) => ({
        dev: 1,
        ino: target === '/p/a.txt' ? 10 : 20,
      }));

      const result = await localFileCtr.handleMoveFiles({
        items: [{ newPath: '/p/sub/a.txt', oldPath: '/p/a.txt' }],
      });

      expect(result).toEqual([
        {
          error: 'An item already exists at the target path: /p/sub/a.txt.',
          newPath: undefined,
          sourcePath: '/p/a.txt',
          success: false,
        },
      ]);
      expect(mockFsPromises.rename).not.toHaveBeenCalled();
    });
  });

  describe('handleCreateFile', () => {
    it('creates the file exclusively so an existing one is never overwritten', async () => {
      vi.mocked(mockFsPromises.mkdir).mockResolvedValue(undefined);
      vi.mocked(mockFsPromises.writeFile).mockResolvedValue(undefined);

      const result = await localFileCtr.handleCreateFile({ path: '/p/new.ts' });

      expect(result).toEqual({ path: '/p/new.ts', success: true });
      expect(mockFsPromises.writeFile).toHaveBeenCalledWith('/p/new.ts', '', { flag: 'wx' });
    });

    it('reports an existing file as an error', async () => {
      vi.mocked(mockFsPromises.mkdir).mockResolvedValue(undefined);
      vi.mocked(mockFsPromises.writeFile).mockRejectedValue(
        Object.assign(new Error('exists'), { code: 'EEXIST' }),
      );

      const result = await localFileCtr.handleCreateFile({ content: 'x', path: '/p/taken.ts' });

      expect(result).toEqual({
        error: 'An item already exists at /p/taken.ts.',
        path: '/p/taken.ts',
        success: false,
      });
    });
  });

  describe('handleCreateDirectory', () => {
    it('creates the final folder non-recursively', async () => {
      vi.mocked(mockFsPromises.mkdir).mockResolvedValue(undefined);

      const result = await localFileCtr.handleCreateDirectory({ path: '/p/new-dir' });

      expect(result).toEqual({ path: '/p/new-dir', success: true });
      expect(mockFsPromises.mkdir).toHaveBeenCalledTimes(1);
      expect(mockFsPromises.mkdir).toHaveBeenCalledWith('/p/new-dir', { recursive: false });
    });

    it('reports an existing folder as an error', async () => {
      vi.mocked(mockFsPromises.mkdir).mockRejectedValueOnce(
        Object.assign(new Error('exists'), { code: 'EEXIST' }),
      );

      const result = await localFileCtr.handleCreateDirectory({ path: '/p/src' });

      expect(result).toEqual({
        error: 'An item already exists at /p/src.',
        path: '/p/src',
        success: false,
      });
    });
  });

  describe('handleCopyFiles', () => {
    const enoent = () => Object.assign(new Error('missing'), { code: 'ENOENT' });

    it('duplicates in place under a Finder-style name when targetPath is omitted', async () => {
      const existing = new Set(['/p/a.ts', '/p/a copy.ts']);
      vi.mocked(mockFsPromises.lstat).mockImplementation(async (target: string) => {
        if (!existing.has(target)) throw enoent();
        return { isDirectory: () => false };
      });
      vi.mocked(mockFsPromises.cp).mockResolvedValue(undefined);

      const result = await localFileCtr.handleCopyFiles({ items: [{ sourcePath: '/p/a.ts' }] });

      expect(result).toEqual([
        { sourcePath: '/p/a.ts', success: true, targetPath: '/p/a copy 2.ts' },
      ]);
      expect(mockFsPromises.cp).toHaveBeenCalledWith('/p/a.ts', '/p/a copy 2.ts', {
        errorOnExist: true,
        force: false,
        recursive: true,
        verbatimSymlinks: true,
      });
    });

    it('refuses an explicit target that already exists without copying', async () => {
      vi.mocked(mockFsPromises.lstat).mockResolvedValue({ isDirectory: () => true });

      const result = await localFileCtr.handleCopyFiles({
        items: [{ sourcePath: '/p/src', targetPath: '/p/dst' }],
      });

      expect(result).toEqual([
        {
          error: 'An item already exists at the target path: /p/dst.',
          sourcePath: '/p/src',
          success: false,
        },
      ]);
      expect(mockFsPromises.cp).not.toHaveBeenCalled();
    });
  });

  describe('auditSafePaths', () => {
    it('should treat real temporary paths as safe', async () => {
      vi.mocked(mockFsPromises.access).mockResolvedValue(undefined);
      vi.mocked(mockFsPromises.realpath).mockImplementation(async (targetPath: string) => {
        if (targetPath === '/tmp') return '/private/tmp';
        if (targetPath === '/var/tmp') return '/private/var/tmp';
        if (targetPath === '/tmp/out') return '/private/tmp/out';
        return targetPath;
      });

      const result = await localFileCtr.auditSafePaths({
        paths: ['/tmp/out'],
        resolveAgainstScope: '/Users/me/project',
      });

      expect(result).toEqual({ allSafe: true });
    });

    it('should reject safe-path candidates whose real target escapes the temporary roots', async () => {
      vi.mocked(mockFsPromises.access).mockImplementation(async (targetPath: string) => {
        if (targetPath === '/tmp/out/config') {
          throw new Error('ENOENT');
        }
      });
      vi.mocked(mockFsPromises.realpath).mockImplementation(async (targetPath: string) => {
        if (targetPath === '/tmp') return '/private/tmp';
        if (targetPath === '/var/tmp') return '/private/var/tmp';
        if (targetPath === '/tmp/out') return '/Users/me/.ssh';
        return targetPath;
      });

      const result = await localFileCtr.auditSafePaths({
        paths: ['/tmp/out/config'],
        resolveAgainstScope: '/Users/me/project',
      });

      expect(result).toEqual({ allSafe: false });
    });
  });

  describe('handlePrepareSkillDirectory', () => {
    it('should download and extract a skill zip into a local cache directory', async () => {
      const zipped = zipSync({
        'SKILL.md': new TextEncoder().encode('---\nname: Demo\n---\ncontent'),
        'docs/reference.txt': new TextEncoder().encode('hello'),
      });

      fetchMock.mockResolvedValue({
        arrayBuffer: vi
          .fn()
          .mockResolvedValue(
            zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength),
          ),
        ok: true,
        status: 200,
        statusText: 'OK',
      });

      vi.mocked(mockFsPromises.access).mockRejectedValue(new Error('missing cache'));
      vi.mocked(mockFsPromises.mkdir).mockResolvedValue(undefined);
      vi.mocked(mockFsPromises.writeFile).mockResolvedValue(undefined);

      const result = await (localFileCtr as any).handlePrepareSkillDirectory({
        url: 'https://example.com/demo-skill.zip',
        zipHash: 'zip-hash-123',
      });

      expect(result).toEqual({
        extractedDir: '/mock/app/storage/file-storage/skills/extracted/zip-hash-123',
        success: true,
        zipPath: '/mock/app/storage/file-storage/skills/archives/zip-hash-123.zip',
      });
      expect(fetchMock).toHaveBeenCalledWith('https://example.com/demo-skill.zip');
      expect(mockFsPromises.writeFile).toHaveBeenCalledWith(
        '/mock/app/storage/file-storage/skills/archives/zip-hash-123.zip',
        expect.any(Buffer),
      );
      // Extraction goes into a staging dir that is swapped in via rename so
      // the live cache path never exposes a partially written tree.
      expect(mockFsPromises.writeFile).toHaveBeenCalledWith(
        '/mock/app/storage/file-storage/skills/extracted/.staging-zip-hash-123/SKILL.md',
        expect.any(Buffer),
      );
      expect(mockFsPromises.writeFile).toHaveBeenCalledWith(
        '/mock/app/storage/file-storage/skills/extracted/.staging-zip-hash-123/docs/reference.txt',
        expect.any(Buffer),
      );
      expect(mockFsPromises.rename).toHaveBeenCalledWith(
        '/mock/app/storage/file-storage/skills/extracted/.staging-zip-hash-123',
        '/mock/app/storage/file-storage/skills/extracted/zip-hash-123',
      );
    });

    it('should reuse the cached extracted directory when it is already prepared', async () => {
      vi.mocked(mockFsPromises.access).mockResolvedValue(undefined);

      const result = await (localFileCtr as any).handlePrepareSkillDirectory({
        url: 'https://example.com/demo-skill.zip',
        zipHash: 'zip-hash-123',
      });

      expect(result).toEqual({
        extractedDir: '/mock/app/storage/file-storage/skills/extracted/zip-hash-123',
        success: true,
        zipPath: '/mock/app/storage/file-storage/skills/archives/zip-hash-123.zip',
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockFsPromises.writeFile).not.toHaveBeenCalled();
    });
  });

  describe('handleResolveSkillResourcePath', () => {
    it('should resolve a skill resource path from the extracted directory', async () => {
      vi.mocked(mockFsPromises.access).mockResolvedValue(undefined);

      const result = await (localFileCtr as any).handleResolveSkillResourcePath({
        path: 'docs/reference.txt',
        url: 'https://example.com/demo-skill.zip',
        zipHash: 'zip-hash-123',
      });

      expect(result).toEqual({
        fullPath: '/mock/app/storage/file-storage/skills/extracted/zip-hash-123/docs/reference.txt',
        success: true,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should reject paths that escape the extracted skill directory', async () => {
      vi.mocked(mockFsPromises.access).mockResolvedValue(undefined);

      const result = await (localFileCtr as any).handleResolveSkillResourcePath({
        path: '../secrets.txt',
        url: 'https://example.com/demo-skill.zip',
        zipHash: 'zip-hash-123',
      });

      expect(result).toEqual({
        error: 'Unsafe skill resource path: ../secrets.txt',
        success: false,
      });
    });
  });

  describe('handleRenameFile', () => {
    it('should rename file successfully', async () => {
      vi.mocked(mockFsPromises.rename).mockResolvedValue(undefined);

      const result = await localFileCtr.handleRenameFile({
        path: '/test/old.txt',
        newName: 'new.txt',
      });

      expect(result).toEqual({ success: true, newPath: '/test/new.txt' });
      expect(mockFsPromises.rename).toHaveBeenCalledWith('/test/old.txt', '/test/new.txt');
    });

    it('should skip rename when paths are identical', async () => {
      const result = await localFileCtr.handleRenameFile({
        path: '/test/file.txt',
        newName: 'file.txt',
      });

      expect(result).toEqual({ success: true, newPath: '/test/file.txt' });
      expect(mockFsPromises.rename).not.toHaveBeenCalled();
    });

    it('should reject invalid new name with path separators', async () => {
      const result = await localFileCtr.handleRenameFile({
        path: '/test/old.txt',
        newName: '../new.txt',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid new name');
    });

    it('should reject invalid new name with special characters', async () => {
      const result = await localFileCtr.handleRenameFile({
        path: '/test/old.txt',
        newName: 'new:file.txt',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid new name');
    });

    it('should handle file not found error', async () => {
      const error: any = new Error('File not found');
      error.code = 'ENOENT';
      vi.mocked(mockFsPromises.rename).mockRejectedValue(error);

      const result = await localFileCtr.handleRenameFile({
        path: '/test/old.txt',
        newName: 'new.txt',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('File or directory not found');
    });

    it('should refuse to overwrite an existing sibling instead of renaming over it', async () => {
      vi.mocked(mockFsPromises.lstat).mockImplementation(async (target: string) => ({
        dev: 1,
        ino: target === '/test/old.txt' ? 10 : 20,
      }));

      const result = await localFileCtr.handleRenameFile({
        path: '/test/old.txt',
        newName: 'taken.txt',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('already exists');
      expect(mockFsPromises.rename).not.toHaveBeenCalled();
    });

    it('should handle file already exists error', async () => {
      const error: any = new Error('File exists');
      error.code = 'EEXIST';
      vi.mocked(mockFsPromises.rename).mockRejectedValue(error);

      const result = await localFileCtr.handleRenameFile({
        path: '/test/old.txt',
        newName: 'new.txt',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('already exists');
    });
  });

  describe('handleLocalFilesSearch', () => {
    it('should search files successfully', async () => {
      const mockResults = [
        {
          name: 'test.txt',
          path: '/test/test.txt',
          isDirectory: false,
          size: 100,
          type: 'txt',
        },
      ];
      mockSearchService.search.mockResolvedValue(mockResults);

      const result = await localFileCtr.handleLocalFilesSearch({ keywords: 'test' });

      expect(result).toEqual(mockResults);
      expect(mockSearchService.search).toHaveBeenCalledWith('test', {
        keywords: 'test',
        limit: 30,
      });
    });

    it('should use scope as the default search directory', async () => {
      mockSearchService.search.mockResolvedValue([]);

      await localFileCtr.handleLocalFilesSearch({ keywords: 'src', scope: '/workspace/project' });

      expect(mockSearchService.search).toHaveBeenCalledWith('src', {
        keywords: 'src',
        limit: 30,
        onlyIn: '/workspace/project',
      });
    });

    it('should return empty array on search error', async () => {
      mockSearchService.search.mockRejectedValue(new Error('Search failed'));

      const result = await localFileCtr.handleLocalFilesSearch({ keywords: 'test' });

      expect(result).toEqual([]);
    });
  });

  describe('getProjectFileIndex', () => {
    it.each(['git', 'glob'] as const)(
      'returns the shared %s index and authorizes its root for previews',
      async (source) => {
        const index = {
          entries: [
            {
              gitIgnored: true,
              isDirectory: true,
              name: '.husky',
              path: '/workspace/project/.husky',
              relativePath: '.husky/',
            },
          ],
          indexedAt: '2026-09-08T00:00:00.000Z',
          root: '/workspace/project',
          source,
        };
        getProjectFileIndexMock.mockResolvedValueOnce(index);

        const result = await localFileCtr.getProjectFileIndex({ scope: '/workspace/project/src' });

        expect(result).toEqual(index);
        expect(getProjectFileIndexMock).toHaveBeenCalledWith({ scope: '/workspace/project/src' });
        expect(
          mockLocalFileProtocolManager.approveIndexedProjectRoot,
        ).toHaveBeenCalledExactlyOnceWith('/workspace/project');
      },
    );

    it('does not authorize a preview root when indexing fails', async () => {
      getProjectFileIndexMock.mockRejectedValueOnce(new Error('Index unavailable'));

      await expect(
        localFileCtr.getProjectFileIndex({ scope: '/workspace/project' }),
      ).rejects.toThrow('Index unavailable');
      expect(mockLocalFileProtocolManager.approveIndexedProjectRoot).not.toHaveBeenCalled();
    });

    it('returns the index even when preview authorization fails', async () => {
      const index = { entries: [], indexedAt: '', root: '/workspace/project', source: 'git' };
      getProjectFileIndexMock.mockResolvedValueOnce(index);
      mockLocalFileProtocolManager.approveIndexedProjectRoot.mockRejectedValueOnce(
        new Error('Authorization unavailable'),
      );

      await expect(localFileCtr.getProjectFileIndex()).resolves.toEqual(index);
    });
  });

  describe('handleGlobFiles', () => {
    it('should glob files successfully', async () => {
      const mockResult = {
        success: true,
        files: ['/test/file1.txt', '/test/file2.txt'],
        total_files: 2,
      };
      mockSearchService.glob.mockResolvedValue(mockResult);

      const result = await localFileCtr.handleGlobFiles({
        pattern: '*.txt',
        scope: '/test',
      });

      expect(result.success).toBe(true);
      expect(result.files).toEqual(['/test/file1.txt', '/test/file2.txt']);
      expect(result.total_files).toBe(2);
      expect(mockSearchService.glob).toHaveBeenCalledWith({
        pattern: '*.txt',
        scope: '/test',
      });
    });

    it('should handle glob error', async () => {
      const mockResult = {
        success: false,
        files: [],
        total_files: 0,
        error: 'Glob failed',
      };
      mockSearchService.glob.mockResolvedValue(mockResult);

      const result = await localFileCtr.handleGlobFiles({
        pattern: '*.txt',
      });

      expect(result).toEqual({
        success: false,
        files: [],
        total_files: 0,
        error: 'Glob failed',
      });
    });
  });

  describe('handleEditFile', () => {
    it('should replace a unique occurrence successfully', async () => {
      const disk = useDisk({ '/test/file.txt': 'Hello world\nGreetings again\nGoodbye world' });

      const result = await localFileCtr.handleEditFile(createEditFileInput());

      expect(result.success).toBe(true);
      expect(result.replacements).toBe(1);
      expect(result.linesAdded).toBe(1);
      expect(result.linesDeleted).toBe(1);
      expect(result.diffText).toContain('diff --git a/test/file.txt b/test/file.txt');
      expect(disk.get('/test/file.txt')).toBe('Hi world\nGreetings again\nGoodbye world');
    });

    // Editing an arbitrary one of several matches is worse than not editing:
    // the caller was told "replaced 1 occurrence(s)" either way, so a wrong
    // target went unnoticed.
    it('should refuse an ambiguous old_string instead of editing the first match', async () => {
      const originalContent = 'Hello world\nHello again\nGoodbye world';
      vi.mocked(mockFsPromises.readFile).mockResolvedValue(originalContent);

      const result = await localFileCtr.handleEditFile(createEditFileInput());

      expect(result.success).toBe(false);
      expect(result.replacements).toBe(0);
      expect(result.error).toContain('not unique');
      expect(result.error).toContain('L1, L2');
      expect(mockFsPromises.writeFile).not.toHaveBeenCalled();
    });

    it('should replace all occurrences when replace_all is true', async () => {
      const disk = useDisk({ '/test/file.txt': 'Hello world\nHello again\nHello there' });

      const result = await localFileCtr.handleEditFile({
        file_path: '/test/file.txt',
        old_string: 'Hello',
        new_string: 'Hi',
        replace_all: true,
      });

      expect(result.success).toBe(true);
      expect(result.replacements).toBe(3);
      expect(result.linesAdded).toBe(3);
      expect(result.linesDeleted).toBe(3);
      expect(disk.get('/test/file.txt')).toBe('Hi world\nHi again\nHi there');
    });

    it('should handle multiline replacement correctly', async () => {
      useDisk({ '/test/file.js': 'function test() {\n  console.log("old");\n}' });

      const result = await localFileCtr.handleEditFile({
        file_path: '/test/file.js',
        old_string: 'console.log("old");',
        new_string: 'console.log("new");\n  console.log("added");',
        replace_all: false,
      });

      expect(result.success).toBe(true);
      expect(result.replacements).toBe(1);
      expect(result.linesAdded).toBe(2);
      expect(result.linesDeleted).toBe(1);
    });

    it('should return error when old_string is not found', async () => {
      const originalContent = 'Hello world';
      vi.mocked(mockFsPromises.readFile).mockResolvedValue(originalContent);

      const result = await localFileCtr.handleEditFile({
        file_path: '/test/file.txt',
        old_string: 'NonExistent',
        new_string: 'New',
        replace_all: false,
      });

      expect(result.success).toBe(false);
      // The message now names the file and why the match failed.
      expect(result.error).toContain('The specified old_string was not found in /test/file.txt');
      expect(result.error).toContain('None of it appears in the file');
      expect(result.replacements).toBe(0);
      expect(mockFsPromises.writeFile).not.toHaveBeenCalled();
    });

    it('should handle file read error', async () => {
      vi.mocked(mockFsPromises.readFile).mockRejectedValue(new Error('Permission denied'));

      const result = await localFileCtr.handleEditFile(createEditFileInput());

      expect(result.success).toBe(false);
      expect(result.error).toBe('Permission denied');
      expect(result.replacements).toBe(0);
    });

    it('should handle file write error', async () => {
      const originalContent = 'Hello world';
      vi.mocked(mockFsPromises.readFile).mockResolvedValue(originalContent);
      vi.mocked(mockFsPromises.writeFile).mockRejectedValue(new Error('Disk full'));

      const result = await localFileCtr.handleEditFile(createEditFileInput());

      expect(result.success).toBe(false);
      expect(result.error).toBe('Disk full');
      expect(closeTemp).toHaveBeenCalledOnce();
      expect(closeTemp).toHaveBeenCalledBefore(mockFsPromises.rm);
      expect(mockFsPromises.rm).toHaveBeenCalledWith(mockFsPromises.open.mock.calls[0][0], {
        force: true,
      });
      expect(mockFsPromises.rename).not.toHaveBeenCalled();
    });

    it('should generate correct diff format', async () => {
      useDisk({ '/test/file.txt': 'line 1\nline 2\nline 3' });

      const result = await localFileCtr.handleEditFile({
        file_path: '/test/file.txt',
        old_string: 'line 2',
        new_string: 'modified line 2',
        replace_all: false,
      });

      expect(result.success).toBe(true);
      expect(result.diffText).toContain('diff --git a/test/file.txt b/test/file.txt');
      expect(result.diffText).toContain('-line 2');
      expect(result.diffText).toContain('+modified line 2');
    });
  });

  describe('listLocalFiles', () => {
    it('should list directory contents successfully', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['file1.txt', 'file2.txt', 'folder1']);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        if (name === 'folder1') {
          return createFileStats(true, 4096) as any;
        }
        return {
          isDirectory: () => false,
          birthtime: new Date('2024-01-02'),
          mtime: new Date('2024-01-10'),
          atime: new Date('2024-01-18'),
          size: 1024,
        } as any;
      });

      const result = await localFileCtr.listLocalFiles({ path: '/test' });

      expect(result.files).toHaveLength(3);
      expect(result.totalCount).toBe(3);
      expect(mockFsPromises.readdir).toHaveBeenCalledWith('/test');
    });

    it('should filter out system files like .DS_Store and Thumbs.db', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue([
        'file1.txt',
        '.DS_Store',
        'Thumbs.db',
        'folder1',
      ]);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        if (name === 'folder1') {
          return createFileStats(true, 4096) as any;
        }
        return {
          isDirectory: () => false,
          birthtime: new Date('2024-01-02'),
          mtime: new Date('2024-01-10'),
          atime: new Date('2024-01-18'),
          size: 1024,
        } as any;
      });

      const result = await localFileCtr.listLocalFiles({ path: '/test' });

      // Should only contain file1.txt and folder1, not .DS_Store or Thumbs.db
      expect(result.files).toHaveLength(2);
      expect(result.totalCount).toBe(2);
      expect(result.files.map((r) => r.name)).not.toContain('.DS_Store');
      expect(result.files.map((r) => r.name)).not.toContain('Thumbs.db');
      expect(result.files.map((r) => r.name)).toContain('folder1');
      expect(result.files.map((r) => r.name)).toContain('file1.txt');
    });

    it('should filter out $RECYCLE.BIN system folder', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['file1.txt', '$RECYCLE.BIN', 'folder1']);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        const isDir = name === 'folder1' || name === '$RECYCLE.BIN';
        return {
          isDirectory: () => isDir,
          birthtime: new Date('2024-01-01'),
          mtime: new Date('2024-01-15'),
          atime: new Date('2024-01-20'),
          size: isDir ? 4096 : 1024,
        } as any;
      });

      const result = await localFileCtr.listLocalFiles({ path: '/test' });

      // Should not contain $RECYCLE.BIN
      expect(result.files).toHaveLength(2);
      expect(result.totalCount).toBe(2);
      expect(result.files.map((r) => r.name)).not.toContain('$RECYCLE.BIN');
    });

    it('should sort by name ascending when specified', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['zebra.txt', 'alpha.txt', 'apple.txt']);
      vi.mocked(mockFsPromises.stat).mockResolvedValue(createFileStats(false, 1024) as any);

      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        sortBy: 'name',
        sortOrder: 'asc',
      });

      expect(result.files.map((r) => r.name)).toEqual(['alpha.txt', 'apple.txt', 'zebra.txt']);
    });

    it('should sort by modifiedTime descending by default', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['old.txt', 'new.txt', 'mid.txt']);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        const dates: Record<string, Date> = {
          'new.txt': new Date('2024-01-20'),
          'mid.txt': new Date('2024-01-15'),
          'old.txt': new Date('2024-01-01'),
        };
        return {
          isDirectory: () => false,
          birthtime: new Date('2024-01-01'),
          mtime: dates[name!] || new Date('2024-01-01'),
          atime: new Date('2024-01-20'),
          size: 1024,
        } as any;
      });

      const result = await localFileCtr.listLocalFiles({ path: '/test' });

      // Default sort: modifiedTime descending (newest first)
      expect(result.files.map((r) => r.name)).toEqual(['new.txt', 'mid.txt', 'old.txt']);
    });

    it('should sort by size ascending when specified', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['large.txt', 'small.txt', 'medium.txt']);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        const sizes: Record<string, number> = {
          'large.txt': 10000,
          'medium.txt': 5000,
          'small.txt': 1000,
        };
        return {
          isDirectory: () => false,
          birthtime: new Date('2024-01-01'),
          mtime: new Date('2024-01-15'),
          atime: new Date('2024-01-20'),
          size: sizes[name!] || 1024,
        } as any;
      });

      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        sortBy: 'size',
        sortOrder: 'asc',
      });

      expect(result.files.map((r) => r.name)).toEqual(['small.txt', 'medium.txt', 'large.txt']);
    });

    it('should apply limit parameter', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue([
        'file1.txt',
        'file2.txt',
        'file3.txt',
        'file4.txt',
        'file5.txt',
      ]);
      vi.mocked(mockFsPromises.stat).mockResolvedValue(createFileStats(false, 1024) as any);

      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        limit: 3,
      });

      expect(result.files).toHaveLength(3);
      expect(result.totalCount).toBe(5); // Total is 5, but limited to 3
    });

    it('should use default limit of 100', async () => {
      // Create 150 files
      const files = Array.from({ length: 150 }, (_, i) => `file${i}.txt`);
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(files);
      vi.mocked(mockFsPromises.stat).mockResolvedValue(createFileStats(false, 1024) as any);

      const result = await localFileCtr.listLocalFiles({ path: '/test' });

      expect(result.files).toHaveLength(100);
      expect(result.totalCount).toBe(150); // Total is 150, but limited to 100
    });

    it('should sort by createdTime ascending when specified', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue([
        'newest.txt',
        'oldest.txt',
        'middle.txt',
      ]);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        const dates: Record<string, Date> = {
          'newest.txt': new Date('2024-03-01'),
          'middle.txt': new Date('2024-02-01'),
          'oldest.txt': new Date('2024-01-01'),
        };
        return {
          isDirectory: () => false,
          birthtime: dates[name!] || new Date('2024-01-01'),
          mtime: new Date('2024-01-15'),
          atime: new Date('2024-01-20'),
          size: 1024,
        } as any;
      });

      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        sortBy: 'createdTime',
        sortOrder: 'asc',
      });

      expect(result.files.map((r) => r.name)).toEqual(['oldest.txt', 'middle.txt', 'newest.txt']);
    });

    it('should sort by createdTime descending when specified', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue([
        'newest.txt',
        'oldest.txt',
        'middle.txt',
      ]);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        const dates: Record<string, Date> = {
          'newest.txt': new Date('2024-03-01'),
          'middle.txt': new Date('2024-02-01'),
          'oldest.txt': new Date('2024-01-01'),
        };
        return {
          isDirectory: () => false,
          birthtime: dates[name!] || new Date('2024-01-01'),
          mtime: new Date('2024-01-15'),
          atime: new Date('2024-01-20'),
          size: 1024,
        } as any;
      });

      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        sortBy: 'createdTime',
        sortOrder: 'desc',
      });

      expect(result.files.map((r) => r.name)).toEqual(['newest.txt', 'middle.txt', 'oldest.txt']);
    });

    it('should sort by name descending when specified', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['alpha.txt', 'zebra.txt', 'middle.txt']);
      vi.mocked(mockFsPromises.stat).mockResolvedValue(createFileStats(false, 1024) as any);

      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        sortBy: 'name',
        sortOrder: 'desc',
      });

      expect(result.files.map((r) => r.name)).toEqual(['zebra.txt', 'middle.txt', 'alpha.txt']);
    });

    it('should sort by size descending when specified', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['small.txt', 'large.txt', 'medium.txt']);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        const sizes: Record<string, number> = {
          'large.txt': 10000,
          'medium.txt': 5000,
          'small.txt': 1000,
        };
        return {
          isDirectory: () => false,
          birthtime: new Date('2024-01-01'),
          mtime: new Date('2024-01-15'),
          atime: new Date('2024-01-20'),
          size: sizes[name!] || 1024,
        } as any;
      });

      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        sortBy: 'size',
        sortOrder: 'desc',
      });

      expect(result.files.map((r) => r.name)).toEqual(['large.txt', 'medium.txt', 'small.txt']);
    });

    it('should sort by modifiedTime ascending when specified', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['old.txt', 'new.txt', 'mid.txt']);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        const dates: Record<string, Date> = {
          'new.txt': new Date('2024-01-20'),
          'mid.txt': new Date('2024-01-15'),
          'old.txt': new Date('2024-01-01'),
        };
        return {
          isDirectory: () => false,
          birthtime: new Date('2024-01-01'),
          mtime: dates[name!] || new Date('2024-01-01'),
          atime: new Date('2024-01-20'),
          size: 1024,
        } as any;
      });

      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        sortBy: 'modifiedTime',
        sortOrder: 'asc',
      });

      expect(result.files.map((r) => r.name)).toEqual(['old.txt', 'mid.txt', 'new.txt']);
    });

    it('should handle empty directory with sort options', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue([]);

      const result = await localFileCtr.listLocalFiles({
        path: '/empty',
        sortBy: 'name',
        sortOrder: 'asc',
      });

      expect(result.files).toEqual([]);
      expect(result.totalCount).toBe(0);
    });

    it('should apply limit after sorting', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue([
        'file1.txt',
        'file2.txt',
        'file3.txt',
        'file4.txt',
        'file5.txt',
      ]);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        const name = (filePath as string).split('/').pop();
        const dates: Record<string, Date> = {
          'file1.txt': new Date('2024-01-01'),
          'file2.txt': new Date('2024-01-02'),
          'file3.txt': new Date('2024-01-03'),
          'file4.txt': new Date('2024-01-04'),
          'file5.txt': new Date('2024-01-05'),
        };
        return {
          isDirectory: () => false,
          birthtime: new Date('2024-01-01'),
          mtime: dates[name!] || new Date('2024-01-01'),
          atime: new Date('2024-01-20'),
          size: 1024,
        } as any;
      });

      // Sort by modifiedTime desc (default) and limit to 3
      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        limit: 3,
      });

      // Should get the 3 newest files
      expect(result.files).toHaveLength(3);
      expect(result.totalCount).toBe(5); // Total is 5, but limited to 3
      expect(result.files.map((r) => r.name)).toEqual(['file5.txt', 'file4.txt', 'file3.txt']);
    });

    it('should handle limit larger than file count', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['file1.txt', 'file2.txt']);
      vi.mocked(mockFsPromises.stat).mockResolvedValue(createFileStats(false, 1024) as any);

      const result = await localFileCtr.listLocalFiles({
        path: '/test',
        limit: 1000,
      });

      expect(result.files).toHaveLength(2);
      expect(result.totalCount).toBe(2);
    });

    it('should return file metadata including size, times and type', async () => {
      const createdTime = new Date('2024-01-01');
      const modifiedTime = new Date('2024-01-15');
      const accessTime = new Date('2024-01-20');

      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['document.pdf']);
      vi.mocked(mockFsPromises.stat).mockResolvedValue({
        isDirectory: () => false,
        birthtime: createdTime,
        mtime: modifiedTime,
        atime: accessTime,
        size: 2048,
      } as any);

      const result = await localFileCtr.listLocalFiles({ path: '/test' });

      expect(result.files).toHaveLength(1);
      expect(result.totalCount).toBe(1);
      expect(result.files[0]).toEqual({
        name: 'document.pdf',
        path: '/test/document.pdf',
        isDirectory: false,
        size: 2048,
        type: 'pdf',
        createdTime,
        modifiedTime,
        lastAccessTime: accessTime,
      });
    });

    it('should return empty result when directory read fails', async () => {
      vi.mocked(mockFsPromises.readdir).mockRejectedValue(new Error('Permission denied'));

      const result = await localFileCtr.listLocalFiles({ path: '/protected' });

      expect(result.files).toEqual([]);
      expect(result.totalCount).toBe(0);
    });

    it('should skip files that cannot be stat', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['good.txt', 'bad.txt']);
      vi.mocked(mockFsPromises.stat).mockImplementation(async (filePath) => {
        if ((filePath as string).includes('bad.txt')) {
          throw new Error('Cannot stat file');
        }
        return createFileStats(false, 1024) as any;
      });

      const result = await localFileCtr.listLocalFiles({ path: '/test' });

      // Should only contain good.txt, bad.txt should be skipped
      expect(result.files).toHaveLength(1);
      expect(result.totalCount).toBe(1);
      expect(result.files[0].name).toBe('good.txt');
    });

    it('should handle directory type correctly', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['my_folder']);
      vi.mocked(mockFsPromises.stat).mockResolvedValue(createFileStats(true, 4096) as any);

      const result = await localFileCtr.listLocalFiles({ path: '/test' });

      expect(result.files).toHaveLength(1);
      expect(result.totalCount).toBe(1);
      expect(result.files[0].isDirectory).toBe(true);
      expect(result.files[0].type).toBe('directory');
    });

    it('should handle files without extension', async () => {
      vi.mocked(mockFsPromises.readdir).mockResolvedValue(['Makefile', 'README']);
      vi.mocked(mockFsPromises.stat).mockResolvedValue({
        isDirectory: () => false,
        birthtime: new Date('2024-01-01'),
        mtime: new Date('2024-01-15'),
        atime: new Date('2024-01-20'),
        size: 512,
      } as any);

      const result = await localFileCtr.listLocalFiles({ path: '/test' });

      expect(result.files).toHaveLength(2);
      expect(result.totalCount).toBe(2);
      // Files without extension should have empty type
      expect(result.files[0].type).toBe('');
      expect(result.files[1].type).toBe('');
    });
  });

  describe('handleGrepContent', () => {
    beforeEach(() => {
      vi.mocked(mockContentSearchService.grep).mockReset();
    });

    it('should delegate grep to contentSearchService', async () => {
      const mockResult = {
        success: true,
        matches: ['/test/file.txt'],
        total_matches: 1,
      };
      vi.mocked(mockContentSearchService.grep).mockResolvedValue(mockResult);

      const params = {
        'pattern': 'test',
        'path': '/test/file.txt',
        '-i': true,
      };

      const result = await localFileCtr.handleGrepContent(params);

      expect(mockContentSearchService.grep).toHaveBeenCalledWith(params);
      expect(result).toEqual(mockResult);
    });

    it('should return error result from contentSearchService', async () => {
      const mockResult = {
        success: false,
        matches: [],
        total_matches: 0,
        error: 'Search failed',
      };
      vi.mocked(mockContentSearchService.grep).mockResolvedValue(mockResult);

      const result = await localFileCtr.handleGrepContent({
        pattern: 'test',
        path: '/nonexistent',
      });

      expect(result.success).toBe(false);
      expect(result.error).toBe('Search failed');
    });

    it('should pass all parameters to contentSearchService', async () => {
      const mockResult = {
        success: true,
        matches: ['/test/file.txt:2:test line'],
        total_matches: 1,
      };
      vi.mocked(mockContentSearchService.grep).mockResolvedValue(mockResult);

      const params = {
        'pattern': 'test',
        'path': '/test',
        'output_mode': 'content' as const,
        '-n': true,
        '-i': true,
        'glob': '*.ts',
        'head_limit': 10,
      };

      await localFileCtr.handleGrepContent(params);

      expect(mockContentSearchService.grep).toHaveBeenCalledWith(params);
    });
  });

  describe('trashLocalFiles', () => {
    it('reports every path when a later one fails, so earlier trashed items are not lost', async () => {
      vi.mocked(mockShell.trashItem)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('Operation not permitted'))
        .mockResolvedValueOnce(undefined);

      const result = await localFileCtr.trashLocalFiles({
        paths: ['/p/first.txt', '/p/locked.txt', '/p/third.txt'],
      });

      // The batch is not atomic: first and third really are in the trash, so a
      // bare { success: false } would strand them in the caller's tree.
      expect(result.success).toBe(false);
      expect(result.items).toEqual([
        { path: '/p/first.txt', success: true },
        { error: 'Operation not permitted', path: '/p/locked.txt', success: false },
        { path: '/p/third.txt', success: true },
      ]);
      expect(mockShell.trashItem).toHaveBeenCalledTimes(3);
    });

    it('succeeds only when every path was trashed', async () => {
      vi.mocked(mockShell.trashItem).mockResolvedValue(undefined);

      const result = await localFileCtr.trashLocalFiles({ paths: ['/p/a.txt', '/p/b.txt'] });

      expect(result).toEqual({
        items: [
          { path: '/p/a.txt', success: true },
          { path: '/p/b.txt', success: true },
        ],
        success: true,
      });
    });

    it('rejects an empty batch without touching the trash', async () => {
      const result = await localFileCtr.trashLocalFiles({ paths: [] });

      expect(result).toEqual({ items: [], success: false });
      expect(mockShell.trashItem).not.toHaveBeenCalled();
    });
  });
});
