import type { SkillResourceMeta, SkillResourceTreeNode } from '@lobechat/types';
import { zipSync } from 'fflate';
import { sha256 } from 'js-sha256';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SkillResourceService } from './resource';

// Create mock functions that can be inspected
const mockCreateGlobalFile = vi.fn().mockResolvedValue({ fileHash: 'mock-file-hash' });
const mockGetFileContentByHash = vi.fn().mockResolvedValue('file content');
const mockGetFileByteArrayByHash = vi
  .fn()
  .mockResolvedValue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
const mockFindContentsRecorded = vi.fn(
  async (hashes: string[], _prefix: string) => new Set(hashes),
);
const mockIsContentStored = vi.fn().mockResolvedValue(false);
const mockUploadBuffer = vi.fn().mockResolvedValue({ key: 'mock-key' });

// Mock FileService only (no longer need FileModel)
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {
      createGlobalFile: mockCreateGlobalFile,
      findContentsRecorded: mockFindContentsRecorded,
      getFileByteArrayByHash: mockGetFileByteArrayByHash,
      getFileContentByHash: mockGetFileContentByHash,
      isContentStored: mockIsContentStored,
      uploadBuffer: mockUploadBuffer,
    };
  }),
}));

describe('SkillResourceService', () => {
  describe('listResources (buildTree)', () => {
    it('should build flat file list', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = {
        'README.md': { fileHash: 'hash1', size: 100 },
        'config.json': { fileHash: 'hash2', size: 200 },
      };

      const tree = await service.listResources(resources);

      expect(tree).toHaveLength(2);
      expect(tree[0]).toEqual({
        children: undefined,
        name: 'README.md',
        path: 'README.md',
        type: 'file',
      });
      expect(tree[1]).toEqual({
        children: undefined,
        name: 'config.json',
        path: 'config.json',
        type: 'file',
      });
    });

    it('should build nested directory structure', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = {
        'lib/utils.ts': { fileHash: 'hash1', size: 100 },
        'lib/helpers.ts': { fileHash: 'hash2', size: 200 },
        'src/index.ts': { fileHash: 'hash3', size: 300 },
      };

      const tree = await service.listResources(resources);

      expect(tree).toHaveLength(2);

      // lib directory
      const libDir = tree.find((n) => n.name === 'lib');
      expect(libDir).toBeDefined();
      expect(libDir?.type).toBe('directory');
      expect(libDir?.children).toHaveLength(2);
      expect(libDir?.children?.map((c) => c.name).sort()).toEqual(['helpers.ts', 'utils.ts']);

      // src directory
      const srcDir = tree.find((n) => n.name === 'src');
      expect(srcDir).toBeDefined();
      expect(srcDir?.type).toBe('directory');
      expect(srcDir?.children).toHaveLength(1);
      expect(srcDir?.children?.[0].name).toBe('index.ts');
    });

    it('should build deeply nested structure', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = {
        'a/b/c/d.txt': { fileHash: 'hash1', size: 100 },
      };

      const tree = await service.listResources(resources);

      expect(tree).toHaveLength(1);
      expect(tree[0].name).toBe('a');
      expect(tree[0].type).toBe('directory');
      expect(tree[0].children?.[0].name).toBe('b');
      expect(tree[0].children?.[0].children?.[0].name).toBe('c');
      expect(tree[0].children?.[0].children?.[0].children?.[0].name).toBe('d.txt');
      expect(tree[0].children?.[0].children?.[0].children?.[0].type).toBe('file');
    });

    it('should handle mixed files and directories', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = {
        'README.md': { fileHash: 'hash1', size: 100 },
        'lib/index.ts': { fileHash: 'hash2', size: 200 },
        'lib/utils/helper.ts': { fileHash: 'hash3', size: 300 },
      };

      const tree = await service.listResources(resources);

      expect(tree).toHaveLength(2);

      // README.md at root
      const readme = tree.find((n) => n.name === 'README.md');
      expect(readme?.type).toBe('file');

      // lib directory with nested utils
      const lib = tree.find((n) => n.name === 'lib');
      expect(lib?.type).toBe('directory');
      expect(lib?.children).toHaveLength(2);

      const utils = lib?.children?.find((n) => n.name === 'utils');
      expect(utils?.type).toBe('directory');
      expect(utils?.children?.[0].name).toBe('helper.ts');
    });

    it('should handle empty resources', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const tree = await service.listResources({});

      expect(tree).toEqual([]);
    });

    it('should sort paths alphabetically', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = {
        'z.txt': { fileHash: 'hash1', size: 100 },
        'a.txt': { fileHash: 'hash2', size: 200 },
        'm.txt': { fileHash: 'hash3', size: 300 },
      };

      const tree = await service.listResources(resources);

      expect(tree.map((n) => n.name)).toEqual(['a.txt', 'm.txt', 'z.txt']);
    });
  });

  describe('listResources with content', () => {
    const contentOf = (nodes: SkillResourceTreeNode[]): Record<string, string | undefined> =>
      Object.assign(
        {},
        ...nodes.map((node) =>
          node.type === 'file' ? { [node.path]: node.content } : contentOf(node.children ?? []),
        ),
      );
    /** `count` notes and an image, stored one by one and in a zip. */
    const storePackage = (count: number) => {
      const files: Record<string, Buffer> = { 'cover.png': Buffer.from([0x89, 0x50]) };
      for (let i = 0; i < count; i++) files[`notes/${i}.md`] = Buffer.from(`# 笔记 ${i}`);
      const objects = new Map<string, Uint8Array>([
        ['zip-hash', zipSync({ 'SKILL.md': Buffer.from('body'), ...files })],
      ]);
      const resources: Record<string, SkillResourceMeta> = {};
      for (const [path, data] of Object.entries(files)) {
        objects.set(sha256(data), data);
        resources[path] = { fileHash: sha256(data), size: data.length };
      }
      mockGetFileByteArrayByHash.mockClear();
      mockGetFileByteArrayByHash.mockImplementation(async (hash) => {
        const data = objects.get(hash);
        if (!data) throw new Error(`missing ${hash}`);
        return data;
      });
      return { objects, resources };
    };

    it('reads the text files of a large skill from its zip at once', async () => {
      const { resources } = storePackage(40);
      const service = new SkillResourceService({} as any, 'user-1');

      const content = contentOf(await service.listResources(resources, true, 'zip-hash'));

      expect(mockGetFileByteArrayByHash).toHaveBeenCalledExactlyOnceWith('zip-hash');
      expect(content['notes/39.md']).toBe('# 笔记 39');
      expect(Object.values(content).filter(Boolean)).toHaveLength(40);
      expect(content).toHaveProperty(['cover.png'], undefined);
    });

    it('still shows the other files when one cannot be read', async () => {
      const { objects, resources } = storePackage(2);
      objects.delete(resources['notes/0.md'].fileHash);
      const service = new SkillResourceService({} as any, 'user-1');

      const content = contentOf(await service.listResources(resources, true, 'zip-hash'));

      expect(content).toEqual({
        'cover.png': undefined,
        'notes/0.md': undefined,
        'notes/1.md': '# 笔记 1',
      });
    });
  });

  describe('storeResources', () => {
    beforeEach(() => {
      mockCreateGlobalFile.mockClear();
      mockUploadBuffer.mockClear();
    });

    it('should store resources with zipHash prefix and return SkillResourceMeta', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = new Map([
        ['README.md', Buffer.from('# README')],
        ['lib/utils.ts', Buffer.from('export const util = 1')],
      ]);

      const result = await service.storeResources('abc123hash', resources);

      expect(Object.keys(result)).toHaveLength(2);
      // Result should be Record<VirtualPath, SkillResourceMeta>
      expect(result['README.md']).toHaveProperty('fileHash');
      expect(result['README.md'].fileHash).toHaveLength(64); // sha256 hash length
      expect(result['lib/utils.ts']).toHaveProperty('fileHash');
      expect(result['lib/utils.ts'].fileHash).toHaveLength(64);
    });

    it('uploads resources concurrently, with a bounded number in flight', async () => {
      // A Market skill can carry hundreds of files; one upload at a time made a
      // 847-file skill take ~26s to install while the @mention send waited.
      let inFlight = 0;
      let peak = 0;
      mockUploadBuffer.mockImplementation(async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return { key: 'mock-key' };
      });
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = new Map(
        Array.from({ length: 40 }, (_, i) => [`file-${i}.md`, Buffer.from(`# ${i}`)] as const),
      );

      const result = await service.storeResources('zip-many', resources);

      expect(Object.keys(result)).toHaveLength(40);
      expect(result['file-39.md'].size).toBe(4);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(16);
      mockUploadBuffer.mockResolvedValue({ key: 'mock-key' });
    });

    it('registers each distinct content once, even when several paths share it', async () => {
      // Concurrent workers registering one hash race on the global file insert
      // (check-then-insert on its primary key), failing the whole install.
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = new Map([
        ['pkg/__init__.py', Buffer.from('')],
        ['pkg/sub/__init__.py', Buffer.from('')],
        ['pkg/main.py', Buffer.from('print(1)')],
      ]);

      const result = await service.storeResources('zip-dup', resources);

      const registered = mockCreateGlobalFile.mock.calls.map(([file]) => file.fileHash);
      expect(registered).toHaveLength(2);
      expect(new Set(registered).size).toBe(2);
      expect(result['pkg/__init__.py'].fileHash).toBe(result['pkg/sub/__init__.py'].fileHash);
      expect(result['pkg/sub/__init__.py'].size).toBe(0);
      expect(result['pkg/main.py'].fileHash).not.toBe(result['pkg/__init__.py'].fileHash);
    });

    it('uploads only the content no version stored before', async () => {
      const kept = Buffer.from('unchanged rules');
      const changed = Buffer.from('tick 2');
      mockUploadBuffer.mockClear();
      mockCreateGlobalFile.mockClear();
      mockIsContentStored.mockImplementation(async (hash) => hash === sha256(kept));
      const service = new SkillResourceService({} as any, 'user-1');

      const result = await service.storeResources(
        'zip-next',
        new Map([
          ['learnings/LOG.md', changed],
          ['references/rules.md', kept],
        ]),
      );
      mockIsContentStored.mockResolvedValue(false);

      expect(mockUploadBuffer.mock.calls.map(([key]) => key)).toEqual([
        `skills/source_files/blobs/${sha256(changed)}`,
      ]);
      expect(mockCreateGlobalFile).toHaveBeenCalledTimes(1);
      expect(result['references/rules.md']).toEqual({ fileHash: sha256(kept), size: kept.length });
    });

    it('looks up the files of the replaced version together and checks only the rest', async () => {
      const kept = Buffer.from('unchanged rules');
      const foreign = Buffer.from('recorded at a user upload');
      const added = Buffer.from('tick 2');
      const meta = (data: Buffer) => ({ fileHash: sha256(data), size: data.length });
      mockIsContentStored.mockClear();
      mockFindContentsRecorded.mockClear();
      mockFindContentsRecorded.mockResolvedValueOnce(new Set([sha256(kept)]));
      const service = new SkillResourceService({} as any, 'user-1');

      const result = await service.storeResources(
        'zip-next',
        new Map([
          ['learnings/LOG.md', added],
          ['references/copy.md', kept],
          ['references/foreign.md', foreign],
          ['references/rules.md', kept],
        ]),
        {
          'learnings/LOG.md': meta(Buffer.from('tick 1')),
          'references/foreign.md': meta(foreign),
          'references/rules.md': meta(kept),
        },
      );

      expect(mockFindContentsRecorded).toHaveBeenCalledExactlyOnceWith(
        [sha256(foreign), sha256(kept)],
        'skills/source_files/',
      );
      expect(mockIsContentStored.mock.calls.map(([hash]) => hash)).toEqual([
        sha256(added),
        sha256(foreign),
      ]);
      expect(mockUploadBuffer).toHaveBeenCalledTimes(2);
      expect(result).toEqual({
        'learnings/LOG.md': meta(added),
        'references/copy.md': meta(kept),
        'references/foreign.md': meta(foreign),
        'references/rules.md': meta(kept),
      });
    });

    it('should pass content-addressed blob metadata to createGlobalFile', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const data = Buffer.from('# Guide');
      const hash = sha256(data);
      const resources = new Map([['docs/guide.md', data]]);

      await service.storeResources(null, resources);

      expect(mockCreateGlobalFile).toHaveBeenCalledWith(
        expect.objectContaining({
          fileHash: hash,
          fileType: 'text/markdown',
          metadata: {
            dirname: 'skills/source_files/blobs',
            filename: hash,
            path: `skills/source_files/blobs/${hash}`,
          },
          url: `skills/source_files/blobs/${hash}`,
        }),
      );
    });

    it('should use the same content-addressed blob key regardless of path depth or zipHash', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const data = Buffer.from('# README');
      const hash = sha256(data);
      const resources = new Map([['README.md', data]]);

      await service.storeResources('zip456', resources);

      expect(mockCreateGlobalFile).toHaveBeenCalledWith(
        expect.objectContaining({
          fileHash: hash,
          metadata: {
            dirname: 'skills/source_files/blobs',
            filename: hash,
            path: `skills/source_files/blobs/${hash}`,
          },
          url: `skills/source_files/blobs/${hash}`,
        }),
      );
    });

    it('should handle empty resources', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = new Map<string, Buffer>();

      const result = await service.storeResources('abc123hash', resources);

      expect(result).toEqual({});
    });
  });

  describe('readResource', () => {
    it('should read text resource content with utf-8 encoding', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = { 'test.txt': { fileHash: 'abc123fileHash', size: 50 } };

      const result = await service.readResource(resources, 'test.txt');

      expect(result).toEqual({
        content: 'file content',
        encoding: 'utf8',
        fileHash: 'abc123fileHash',
        fileType: 'text/plain',
        path: 'test.txt',
        size: Buffer.byteLength('file content', 'utf8'),
      });
      expect(mockGetFileContentByHash).toHaveBeenCalledWith('abc123fileHash');
    });

    it('should read binary resource content with base64 encoding', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = { 'image.png': { fileHash: 'binaryFileHash', size: 1024 } };
      const binaryData = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      mockGetFileByteArrayByHash.mockResolvedValue(binaryData);

      const result = await service.readResource(resources, 'image.png');

      expect(result).toEqual({
        content: Buffer.from(binaryData).toString('base64'),
        encoding: 'base64',
        fileHash: 'binaryFileHash',
        fileType: 'image/png',
        path: 'image.png',
        size: binaryData.length,
      });
      expect(mockGetFileByteArrayByHash).toHaveBeenCalledWith('binaryFileHash');
    });

    it('should throw error for non-existent path', async () => {
      const service = new SkillResourceService({} as any, 'user-1');
      const resources = { 'test.txt': { fileHash: 'abc123fileHash', size: 50 } };

      await expect(service.readResource(resources, 'non-existent.txt')).rejects.toThrow(
        'Resource not found: non-existent.txt',
      );
    });
  });
});
