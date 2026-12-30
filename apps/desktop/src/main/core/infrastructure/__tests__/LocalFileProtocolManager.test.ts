import { EXTERNAL_PUBLISH_ASSET_MAX_BYTES } from '@lobechat/device-control/file-preview';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocalFileProtocolManager } from '../LocalFileProtocolManager';

const {
  mockApp,
  mockCopyFile,
  mockMkdir,
  mockProtocol,
  mockReadFile,
  mockRealpath,
  mockStat,
  protocolHandlerRef,
} = vi.hoisted(() => {
  const protocolHandlerRef = { current: null as any };

  return {
    mockApp: {
      isReady: vi.fn().mockReturnValue(true),
      whenReady: vi.fn().mockResolvedValue(undefined),
    },
    mockProtocol: {
      handle: vi.fn((_scheme: string, handler: any) => {
        protocolHandlerRef.current = handler;
      }),
    },
    mockCopyFile: vi.fn(),
    mockMkdir: vi.fn(),
    mockReadFile: vi.fn(),
    mockRealpath: vi.fn(),
    mockStat: vi.fn(),
    protocolHandlerRef,
  };
});

vi.mock('electron', () => ({
  app: mockApp,
  protocol: mockProtocol,
}));

vi.mock('node:fs/promises', () => ({
  copyFile: mockCopyFile,
  mkdir: mockMkdir,
  realpath: mockRealpath,
  readFile: mockReadFile,
  stat: mockStat,
}));

vi.mock('node:os', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, default: actual, homedir: () => '/Users/alice' };
});

describe('LocalFileProtocolManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    protocolHandlerRef.current = null;
    mockApp.isReady.mockReturnValue(true);
    mockRealpath.mockImplementation(async (filePath: string) => filePath);
    mockStat.mockImplementation(async () => ({ isFile: () => true, size: 1024 }));
    mockReadFile.mockImplementation(async () => Buffer.from('image-bytes'));
  });

  afterEach(() => {
    protocolHandlerRef.current = null;
  });

  it('exposes scheme metadata for registerSchemesAsPrivileged', () => {
    const manager = new LocalFileProtocolManager();
    expect(manager.protocolScheme).toEqual({
      privileges: expect.objectContaining({
        bypassCSP: false,
        secure: true,
        standard: true,
        supportFetchAPI: true,
      }),
      scheme: 'localfile',
    });
  });

  it('serves a POSIX absolute path with the correct mime type', async () => {
    // Real PNG signature + IHDR chunk header so file-type recognises it as
    // an image. Without a binary-looking buffer the mime resolver's
    // downgrade rule would (correctly) reclassify a `.png` with text body
    // as text/plain.
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    mockReadFile.mockResolvedValue(pngBytes);

    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/Pictures/cat.png',
      workspaceRoot: '/Users/alice',
    });
    if (!url) throw new Error('Expected local file preview URL');

    expect(mockProtocol.handle).toHaveBeenCalledWith('localfile', expect.any(Function));
    const handler = protocolHandlerRef.current;

    const response = await handler({
      headers: new Headers(),
      method: 'GET',
      url,
    });

    expect(mockStat).toHaveBeenCalledWith('/Users/alice/Pictures/cat.png');
    expect(mockReadFile).toHaveBeenCalledWith('/Users/alice/Pictures/cat.png');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('Content-Length')).toBe(String(pngBytes.byteLength));
  });

  it('exposes the file mtime so refreshed previews can detect a replaced file', async () => {
    mockStat.mockImplementation(async () => ({
      isFile: () => true,
      mtimeMs: 1_700_000_000_123,
      size: 4,
    }));
    mockReadFile.mockResolvedValue(Buffer.from('demo'));

    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice/project');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/project/demo.mp4',
      workspaceRoot: '/Users/alice/project',
    });
    if (!url) throw new Error('Expected local file preview URL');

    const response = await protocolHandlerRef.current({
      headers: new Headers(),
      method: 'GET',
      url,
    });

    expect(response.headers.get('X-Preview-Modified-At')).toBe('1700000000123');
  });

  it('short-circuits oversized documents without reading them', async () => {
    const oversized = 20 * 1024 * 1024 + 1;
    mockStat.mockImplementation(async () => ({ isFile: () => true, size: oversized }));

    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice/project');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/project/big.pdf',
      workspaceRoot: '/Users/alice/project',
    });
    if (!url) throw new Error('Expected local file preview URL');

    const handler = protocolHandlerRef.current;
    const response = await handler({ headers: new Headers(), method: 'GET', url });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
    expect(response.headers.get('X-Preview-Content-Size')).toBe(String(oversized));
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('expands ~ paths against the home directory', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice');
    const url = await manager.createPreviewUrl({
      filePath: '~/report.md',
      workspaceRoot: '/Users/alice',
    });
    if (!url) throw new Error('Expected local file preview URL');

    const handler = protocolHandlerRef.current;
    const response = await handler({ headers: new Headers(), method: 'GET', url });

    expect(response.status).toBe(200);
    expect(mockStat).toHaveBeenCalledWith('/Users/alice/report.md');
    expect(mockReadFile).toHaveBeenCalledWith('/Users/alice/report.md');
  });

  it('serves source files as text through the localfile protocol', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice/project');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/project/App.tsx',
      workspaceRoot: '/Users/alice/project',
    });
    if (!url) throw new Error('Expected local file preview URL');
    const handler = protocolHandlerRef.current;

    const response = await handler({
      headers: new Headers(),
      method: 'GET',
      url,
    });

    expect(mockStat).toHaveBeenCalledWith('/Users/alice/project/App.tsx');
    expect(mockReadFile).toHaveBeenCalledWith('/Users/alice/project/App.tsx');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
  });

  it('serves relative HTML resources from a workspace-scoped preview session', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice/project');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/project/pages/index.html',
      resourceScope: 'workspace',
      workspaceRoot: '/Users/alice/project',
    });
    if (!url) throw new Error('Expected workspace preview URL');

    expect(url).toMatch(/^localfile:\/\/preview-[^/]+\/pages\/index\.html$/);

    const resourceUrl = new URL('../assets/app.css', new URL('.', url)).toString();
    const response = await protocolHandlerRef.current({
      headers: new Headers(),
      method: 'GET',
      url: resourceUrl,
    });

    expect(mockStat).toHaveBeenCalledWith('/Users/alice/project/assets/app.css');
    expect(mockReadFile).toHaveBeenCalledWith('/Users/alice/project/assets/app.css');
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin');
  });

  it('resolves root-relative HTML resources against the workspace root', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice/project');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/project/pages/index.html',
      resourceScope: 'workspace',
      workspaceRoot: '/Users/alice/project',
    });
    if (!url) throw new Error('Expected workspace preview URL');

    await protocolHandlerRef.current({
      headers: new Headers(),
      method: 'GET',
      url: new URL('/assets/app.js', url).toString(),
    });

    expect(mockReadFile).toHaveBeenCalledWith('/Users/alice/project/assets/app.js');
  });

  it('rejects workspace preview resources whose symlinks escape the approved root', async () => {
    mockRealpath.mockImplementation(async (filePath: string) =>
      filePath === '/Users/alice/project/assets/private.txt'
        ? '/Users/alice/.ssh/id_rsa'
        : filePath,
    );

    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice/project');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/project/index.html',
      resourceScope: 'workspace',
      workspaceRoot: '/Users/alice/project',
    });
    if (!url) throw new Error('Expected workspace preview URL');

    const response = await protocolHandlerRef.current({
      headers: new Headers(),
      method: 'GET',
      url: new URL('/assets/private.txt', url).toString(),
    });

    expect(response.status).toBe(403);
    expect(mockStat).not.toHaveBeenCalledWith('/Users/alice/.ssh/id_rsa');
    expect(mockReadFile).not.toHaveBeenCalledWith('/Users/alice/.ssh/id_rsa');
  });

  it('rejects forged workspace preview sessions before resolving a path', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();

    const response = await protocolHandlerRef.current({
      headers: new Headers(),
      method: 'GET',
      url: 'localfile://preview-forged/assets/private.txt',
    });

    expect(response.status).toBe(403);
    expect(mockRealpath).not.toHaveBeenCalled();
    expect(mockStat).not.toHaveBeenCalled();
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('does not grant arbitrary workspace text files cross-origin read access', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice/project');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/project/index.html',
      resourceScope: 'workspace',
      workspaceRoot: '/Users/alice/project',
    });
    if (!url) throw new Error('Expected workspace preview URL');

    const response = await protocolHandlerRef.current({
      headers: new Headers(),
      method: 'GET',
      url: new URL('/.env', url).toString(),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
  });

  it('does not mint image-only preview URLs for text files', async () => {
    const manager = new LocalFileProtocolManager();
    await manager.approveWorkspaceRoot('/Users/alice/project');
    mockReadFile.mockResolvedValue(Buffer.from('const value = 1;'));

    const url = await manager.createPreviewUrl({
      accept: 'image',
      filePath: '/Users/alice/project/App.tsx',
      workspaceRoot: '/Users/alice/project',
    });

    expect(url).toBeNull();
    expect(mockReadFile).toHaveBeenCalledWith('/Users/alice/project/App.tsx');
  });

  it('decodes percent-encoded characters in the path', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/My Pictures/图 #.png',
      workspaceRoot: '/Users/alice',
    });
    if (!url) throw new Error('Expected local file preview URL');
    const handler = protocolHandlerRef.current;

    await handler({
      headers: new Headers(),
      method: 'GET',
      url,
    });

    expect(mockStat).toHaveBeenCalledWith('/Users/alice/My Pictures/图 #.png');
  });

  it('rejects requests to a different host', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    const handler = protocolHandlerRef.current;

    const response = await handler({
      headers: new Headers(),
      method: 'GET',
      url: 'localfile://other/Users/alice/cat.png',
    });

    expect(response.status).toBe(404);
    expect(mockStat).not.toHaveBeenCalled();
  });

  it('returns 404 when the path is a directory', async () => {
    mockStat.mockImplementation(async () => ({ isFile: () => false, size: 0 }));

    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/Users/alice');
    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/folder',
      workspaceRoot: '/Users/alice',
    });
    if (!url) throw new Error('Expected local file preview URL');
    const handler = protocolHandlerRef.current;

    const response = await handler({
      headers: new Headers(),
      method: 'GET',
      url,
    });

    expect(response.status).toBe(404);
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('maps ENOENT errors to a 404 response', async () => {
    mockStat.mockImplementation(async () => {
      const err: NodeJS.ErrnoException = new Error('no such file');
      err.code = 'ENOENT';
      throw err;
    });

    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    await manager.approveWorkspaceRoot('/');
    const handler = protocolHandlerRef.current;
    const url = await manager.createPreviewUrl({
      filePath: '/nonexistent.png',
      workspaceRoot: '/',
    });
    if (!url) throw new Error('Expected local file preview URL');

    const response = await handler({
      headers: new Headers(),
      method: 'GET',
      url,
    });

    expect(response.status).toBe(404);
  });

  it('rejects direct localfile requests without a main-issued preview token', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    const handler = protocolHandlerRef.current;

    const response = await handler({
      headers: new Headers(),
      method: 'GET',
      url: 'localfile://file/Users/alice/.ssh/id_rsa',
    });

    expect(response.status).toBe(403);
    expect(mockStat).not.toHaveBeenCalled();
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('rejects forged preview tokens before resolving the requested path', async () => {
    const manager = new LocalFileProtocolManager();
    manager.registerHandler();
    const handler = protocolHandlerRef.current;

    const response = await handler({
      headers: new Headers(),
      method: 'GET',
      url: 'localfile://file/Users/alice/.ssh/id_rsa?token=forged',
    });

    expect(response.status).toBe(403);
    expect(mockRealpath).not.toHaveBeenCalled();
    expect(mockStat).not.toHaveBeenCalled();
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('does not mint preview URLs outside an approved workspace root', async () => {
    const manager = new LocalFileProtocolManager();
    await manager.approveWorkspaceRoot('/Users/alice/project');

    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/.ssh/id_rsa',
      workspaceRoot: '/Users/alice/project',
    });

    expect(url).toBeNull();
  });

  it('mints preview URLs for user-approved external files only', async () => {
    const manager = new LocalFileProtocolManager();

    const url = await manager.createPreviewUrl({
      allowExternalFile: true,
      filePath: '/tmp/worktree-switcher-demo.html',
      workspaceRoot: '/tmp',
    });
    if (!url) throw new Error('Expected external local file preview URL');

    expect(url).toContain('token=');

    const repeatedUrl = await manager.createPreviewUrl({
      filePath: '/tmp/worktree-switcher-demo.html',
      workspaceRoot: '/tmp',
    });
    expect(repeatedUrl).toContain('token=');

    const neighborUrl = await manager.createPreviewUrl({
      filePath: '/tmp/other.html',
      workspaceRoot: '/tmp',
    });
    expect(neighborUrl).toBeNull();
  });

  it('can mint one external URL without granting lasting preview access', async () => {
    const manager = new LocalFileProtocolManager();
    const url = await manager.createPreviewUrl({
      allowExternalFile: true,
      filePath: '/outside/app.css',
      persistExternalApproval: false,
      workspaceRoot: '/Users/alice/project',
    });

    expect(url).toContain('token=');
    await expect(
      manager.createPreviewUrl({
        filePath: '/outside/app.css',
        workspaceRoot: '/Users/alice/project',
      }),
    ).resolves.toBeNull();
  });

  it('reads an external publish asset without the preview cap or lasting approval', async () => {
    mockStat.mockResolvedValue({ isFile: () => true, size: 20 * 1024 * 1024 + 1 });
    mockReadFile.mockResolvedValue(Buffer.from('%PDF publish bytes'));
    const manager = new LocalFileProtocolManager();

    const result = await manager.readExternalFileForPublish({
      filePath: '/outside/big.pdf',
      workspaceRoot: '/Users/alice/project',
    });

    expect(result?.buffer).toEqual(Buffer.from('%PDF publish bytes'));
    expect(mockReadFile).toHaveBeenCalledWith('/outside/big.pdf');
    await expect(
      manager.createPreviewUrl({
        filePath: '/outside/big.pdf',
        workspaceRoot: '/Users/alice/project',
      }),
    ).resolves.toBeNull();
  });

  it('copies an external publish asset into the workspace without lasting approval', async () => {
    const manager = new LocalFileProtocolManager();

    await expect(
      manager.copyExternalFileForPublish({
        filePath: '/outside/logo.png',
        targetPath: '/Users/alice/project/.lobe-artifacts/site/logo.png',
        workspaceRoot: '/Users/alice/project',
      }),
    ).resolves.toBe(true);

    expect(mockMkdir).toHaveBeenCalledWith('/Users/alice/project/.lobe-artifacts/site', {
      recursive: true,
    });
    expect(mockCopyFile).toHaveBeenCalledWith(
      '/outside/logo.png',
      '/Users/alice/project/.lobe-artifacts/site/logo.png',
    );
    await expect(
      manager.createPreviewUrl({
        filePath: '/outside/logo.png',
        workspaceRoot: '/Users/alice/project',
      }),
    ).resolves.toBeNull();
  });

  it('refuses to copy a publish asset to a path outside the workspace', async () => {
    const manager = new LocalFileProtocolManager();

    await expect(
      manager.copyExternalFileForPublish({
        filePath: '/outside/logo.png',
        targetPath: '/Users/alice/project/../elsewhere/logo.png',
        workspaceRoot: '/Users/alice/project',
      }),
    ).resolves.toBe(false);
    expect(mockCopyFile).not.toHaveBeenCalled();
  });

  it('rejects an external publish asset over the limit before reading it', async () => {
    mockStat.mockResolvedValue({
      isFile: () => true,
      size: EXTERNAL_PUBLISH_ASSET_MAX_BYTES + 1,
    });
    const manager = new LocalFileProtocolManager();

    await expect(
      manager.readExternalFileForPublish({
        filePath: '/outside/huge.mp4',
        workspaceRoot: '/Users/alice/project',
      }),
    ).rejects.toThrow('File is too large to publish');
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('rejects a file that grew past the limit after its size was checked', async () => {
    mockStat.mockResolvedValue({ isFile: () => true, size: 10 });
    mockReadFile.mockResolvedValue(Buffer.alloc(21));
    const manager = new LocalFileProtocolManager();

    await expect(
      manager.readExternalFileForPublish({
        filePath: '/outside/report.zip',
        maxBytes: 20,
        workspaceRoot: '/Users/alice/project',
      }),
    ).rejects.toThrow('File is too large to publish');
  });

  it('rejects a file over the caller’s lower limit before reading it', async () => {
    mockStat.mockResolvedValue({ isFile: () => true, size: 21 });
    const manager = new LocalFileProtocolManager();

    await expect(
      manager.readExternalFileForPublish({
        filePath: '/outside/report.zip',
        maxBytes: 20,
        workspaceRoot: '/Users/alice/project',
      }),
    ).rejects.toThrow('File is too large to publish');
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('can approve a project root derived from an already approved nested scope', async () => {
    const manager = new LocalFileProtocolManager();
    await manager.approveWorkspaceRoot('/Users/alice/project/packages/app');
    await manager.approveProjectRootFromScope({
      projectRoot: '/Users/alice/project',
      requestedScope: '/Users/alice/project/packages/app',
    });

    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/project/root.ts',
      workspaceRoot: '/Users/alice/project',
    });
    if (!url) throw new Error('Expected local file preview URL');

    expect(url).toContain('token=');
  });

  it('can mint preview URLs for roots produced by the main-process project index', async () => {
    const manager = new LocalFileProtocolManager();
    await manager.approveIndexedProjectRoot('/Users/alice/project');

    const url = await manager.createPreviewUrl({
      filePath: '/Users/alice/project/App.tsx',
      workspaceRoot: '/Users/alice/project',
    });
    if (!url) throw new Error('Expected local file preview URL');

    expect(url).toContain('token=');
  });

  it('reads preview payloads only from approved project roots', async () => {
    const manager = new LocalFileProtocolManager();
    await manager.approveIndexedProjectRoot('/Users/alice/project');
    mockReadFile.mockResolvedValue(Buffer.from('const value = 1;'));

    const result = await manager.readPreviewFile({
      filePath: '/Users/alice/project/App.tsx',
      workspaceRoot: '/Users/alice/project',
    });

    expect(result).toEqual({
      buffer: Buffer.from('const value = 1;'),
      contentType: 'text/plain; charset=utf-8',
      realPath: '/Users/alice/project/App.tsx',
    });
    expect(mockReadFile).toHaveBeenCalledWith('/Users/alice/project/App.tsx');
  });

  it('short-circuits oversized document preview reads without reading them', async () => {
    const oversized = 20 * 1024 * 1024 + 1;
    mockStat.mockImplementation(async () => ({ isFile: () => true, size: oversized }));

    const manager = new LocalFileProtocolManager();
    await manager.approveIndexedProjectRoot('/Users/alice/project');

    const result = await manager.readPreviewFile({
      filePath: '/Users/alice/project/report.pdf',
      workspaceRoot: '/Users/alice/project',
    });

    expect(result).toEqual({
      buffer: Buffer.alloc(0),
      contentType: 'application/pdf',
      oversized: true,
      realPath: '/Users/alice/project/report.pdf',
    });
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('rejects oversized documents on image-only preview reads without reading them', async () => {
    const oversized = 20 * 1024 * 1024 + 1;
    mockStat.mockImplementation(async () => ({ isFile: () => true, size: oversized }));

    const manager = new LocalFileProtocolManager();
    await manager.approveIndexedProjectRoot('/Users/alice/project');

    const result = await manager.readPreviewFile({
      accept: 'image',
      filePath: '/Users/alice/project/report.docx',
      workspaceRoot: '/Users/alice/project',
    });

    expect(result).toBeNull();
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('still reads oversized non-document files in full', async () => {
    // Only document formats have a content-less fallback; an oversized image
    // must keep the full read so the preview still renders.
    const oversized = 20 * 1024 * 1024 + 1;
    mockStat.mockImplementation(async () => ({ isFile: () => true, size: oversized }));
    mockReadFile.mockResolvedValue(Buffer.from('big-image-bytes'));

    const manager = new LocalFileProtocolManager();
    await manager.approveIndexedProjectRoot('/Users/alice/project');

    const result = await manager.readPreviewFile({
      filePath: '/Users/alice/project/photo.png',
      workspaceRoot: '/Users/alice/project',
    });

    expect(result?.oversized).toBeUndefined();
    expect(mockReadFile).toHaveBeenCalledWith('/Users/alice/project/photo.png');
  });

  it('does not return text payloads for image-only preview reads', async () => {
    const manager = new LocalFileProtocolManager();
    await manager.approveIndexedProjectRoot('/Users/alice/project');
    mockReadFile.mockResolvedValue(Buffer.from('SECRET=value'));

    const result = await manager.readPreviewFile({
      accept: 'image',
      filePath: '/Users/alice/project/.env',
      workspaceRoot: '/Users/alice/project',
    });

    expect(result).toBeNull();
    expect(mockReadFile).toHaveBeenCalledWith('/Users/alice/project/.env');
  });

  it('does not keep external approval when an image-only external preview rejects text', async () => {
    const manager = new LocalFileProtocolManager();
    mockReadFile.mockResolvedValue(Buffer.from('SECRET=value'));

    const result = await manager.readPreviewFile({
      accept: 'image',
      allowExternalFile: true,
      filePath: '/tmp/secret.txt',
      workspaceRoot: '/tmp',
    });

    expect(result).toBeNull();

    const repeatedUrl = await manager.createPreviewUrl({
      filePath: '/tmp/secret.txt',
      workspaceRoot: '/tmp',
    });
    expect(repeatedUrl).toBeNull();
  });

  it('does not read preview payloads outside the approved workspace root', async () => {
    const manager = new LocalFileProtocolManager();
    await manager.approveIndexedProjectRoot('/Users/alice/project');

    const result = await manager.readPreviewFile({
      filePath: '/Users/alice/.ssh/id_rsa',
      workspaceRoot: '/Users/alice/project',
    });

    expect(result).toBeNull();
    expect(mockReadFile).not.toHaveBeenCalled();
  });

  it('defers registration until app ready when not yet ready', async () => {
    mockApp.isReady.mockReturnValue(false);
    let resolveReady: () => void = () => undefined;
    mockApp.whenReady.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveReady = resolve;
      }),
    );

    const manager = new LocalFileProtocolManager();
    manager.registerHandler();

    expect(mockProtocol.handle).not.toHaveBeenCalled();
    resolveReady();
    await new Promise((r) => setImmediate(r));
    expect(mockProtocol.handle).toHaveBeenCalled();
  });
});
