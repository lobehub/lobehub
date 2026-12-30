import { type LobeChatDatabase } from '@lobechat/database';
import {
  type SkillResourceContent,
  type SkillResourceMeta,
  type SkillResourceTreeNode,
} from '@lobechat/types';
import { getMimeType } from '@lobechat/utils';
import debug from 'debug';
import { sha256 } from 'js-sha256';
import pMap from 'p-map';

import { SKILL_FILE_PREFIX } from '@/database/repositories/skillZip';
import { FileService } from '@/server/services/file';

import { SkillResourceError } from './errors';
import { createPackageReader, PACKAGE_READ_CONCURRENCY } from './packageReader';

const log = debug('lobe-chat:service:skill-resource');

const STORE_RESOURCES_CONCURRENCY = 16;
const SKILL_BLOB_DIR = `${SKILL_FILE_PREFIX}blobs`;

function isTextMimeType(mimeType: string): boolean {
  if (mimeType.startsWith('text/')) return true;
  const textApplicationTypes = [
    'application/json',
    'application/xml',
    'application/javascript',
    'application/typescript',
    'application/xhtml+xml',
    'application/x-yaml',
    'application/x-sh',
  ];
  return textApplicationTypes.includes(mimeType);
}

export class SkillResourceService {
  private fileService: FileService;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.fileService = new FileService(db, userId, workspaceId);
  }

  /**
   * Store resource files to S3/globalFiles under content-addressed blob keys
   * (`skills/source_files/blobs/<fileHash>`). Content already stored by any
   * skill version is reused, not uploaded again; only creates globalFiles
   * records (no user files).
   *
   * @param _zipHash - Unused legacy parameter kept for caller compatibility
   * @param resources - Resource file mapping Map<VirtualPath, Buffer>
   * @param current - Files of the version being replaced. Those the new package
   *   keeps are looked up together, so an update costs what it changes and not
   *   a query and a storage request for every file of the skill
   * @returns Record<VirtualPath, SkillResourceMeta> mapping
   */
  async storeResources(
    _zipHash: string | null,
    resources: Map<string, Buffer>,
    current?: Record<string, SkillResourceMeta> | null,
  ): Promise<Record<string, SkillResourceMeta>> {
    log('storeResources: starting with resourceCount=%d', resources.size);
    const result: Record<string, SkillResourceMeta> = {};

    // Paths with identical contents (e.g. several empty `__init__.py`) share one
    // global file; registering that hash from parallel workers would race on its
    // insert, so each distinct content is stored once, from its first path.
    const pathsByHash = new Map<string, { buffer: Buffer; paths: string[] }>();
    for (const [virtualPath, buffer] of resources) {
      const fileHash = sha256(buffer);
      const entry = pathsByHash.get(fileHash);
      if (entry) entry.paths.push(virtualPath);
      else pathsByHash.set(fileHash, { buffer, paths: [virtualPath] });
    }

    const kept = await this.findKept(new Set(pathsByHash.keys()), current);
    for (const fileHash of kept) {
      const { buffer, paths } = pathsByHash.get(fileHash)!;
      for (const virtualPath of paths) result[virtualPath] = { fileHash, size: buffer.length };
      pathsByHash.delete(fileHash);
    }
    log('storeResources: keeping %d stored contents', kept.size);

    // Each file is an object-storage upload plus a row insert; a Market skill can
    // carry hundreds of them, so storing them one at a time dominated install time.
    await pMap(
      pathsByHash.entries(),
      async ([fileHash, { buffer, paths }]) => {
        log('storeResources: storing resource path=%s, size=%d bytes', paths[0], buffer.length);
        const storedHash = await this.storeResource(fileHash, paths[0], buffer);
        for (const virtualPath of paths)
          result[virtualPath] = { fileHash: storedHash, size: buffer.length };
        log('storeResources: stored %d path(s), fileHash=%s', paths.length, storedHash);
      },
      { concurrency: STORE_RESOURCES_CONCURRENCY },
    );

    log('storeResources: completed, stored %d resources', Object.keys(result).length);
    return result;
  }

  /**
   * Read resource file content by hash
   *
   * @param resources - Record<VirtualPath, SkillResourceMeta> mapping
   * @param virtualPath - Virtual path to read
   */
  async readResource(
    resources: Record<string, SkillResourceMeta>,
    virtualPath: string,
  ): Promise<SkillResourceContent> {
    log('readResource: reading path=%s, availablePaths=%o', virtualPath, Object.keys(resources));
    const meta = resources[virtualPath];
    if (!meta) {
      log('readResource: resource not found in mapping, path=%s', virtualPath);
      throw new SkillResourceError(`Resource not found: ${virtualPath}`);
    }
    log('readResource: found fileHash=%s', meta.fileHash);

    const fileType = getMimeType(virtualPath);

    if (isTextMimeType(fileType)) {
      const content = await this.fileService.getFileContentByHash(meta.fileHash);
      log('readResource: fetched text content length=%d, fileType=%s', content.length, fileType);

      return {
        content,
        encoding: 'utf8',
        fileHash: meta.fileHash,
        fileType,
        path: virtualPath,
        size: Buffer.byteLength(content, 'utf8'),
      };
    }

    const bytes = await this.fileService.getFileByteArrayByHash(meta.fileHash);
    const content = Buffer.from(bytes).toString('base64');
    log('readResource: fetched binary content size=%d, fileType=%s', bytes.length, fileType);

    return {
      content,
      encoding: 'base64',
      fileHash: meta.fileHash,
      fileType,
      path: virtualPath,
      size: bytes.length,
    };
  }

  /**
   * Build resource directory tree structure
   * When includeContent is true, also fetches text file contents (binary files are skipped)
   *
   * @param zipFileHash - The package's zip, which many contents are read from at once
   */
  async listResources(
    resources: Record<string, SkillResourceMeta>,
    includeContent?: boolean,
    zipFileHash?: string | null,
  ): Promise<SkillResourceTreeNode[]> {
    const paths = Object.keys(resources);
    log(
      'listResources: building tree for %d paths, includeContent=%s',
      paths.length,
      includeContent,
    );
    const tree = this.buildTree(paths);
    log('listResources: built tree with %d root nodes', tree.length);

    if (includeContent) {
      await this.populateContent(tree, resources, zipFileHash);
    }

    return tree;
  }

  // ===== Content Population =====

  /**
   * Recursively populate text file content into tree nodes
   */
  private async populateContent(
    nodes: SkillResourceTreeNode[],
    resources: Record<string, SkillResourceMeta>,
    zipFileHash?: string | null,
  ): Promise<void> {
    const textFiles: { meta: SkillResourceMeta; node: SkillResourceTreeNode }[] = [];
    const collectFiles = (items: SkillResourceTreeNode[]) => {
      for (const node of items) {
        if (node.type === 'file') {
          const meta = resources[node.path];
          if (meta && isTextMimeType(getMimeType(node.path))) textFiles.push({ meta, node });
        } else if (node.children) {
          collectFiles(node.children);
        }
      }
    };
    collectFiles(nodes);

    const read = await createPackageReader({
      files: textFiles.map(({ meta }) => meta),
      findUrlsByHashes: this.fileService.findUrlsByHashes
        ? (hashes) => this.fileService.findUrlsByHashes(hashes)
        : undefined,
      readByHash: (hash) => this.fileService.getFileByteArrayByHash(hash),
      readByUrl: this.fileService.getFileByteArray
        ? (url) => this.fileService.getFileByteArray(url)
        : undefined,
      zipFileHash,
    });
    await pMap(
      textFiles,
      async ({ meta, node }) => {
        try {
          node.content = Buffer.from(await read(meta)).toString('utf8');
        } catch (error) {
          log('populateContent: failed to read content for %s: %o', node.path, error);
        }
      },
      { concurrency: PACKAGE_READ_CONCURRENCY },
    );
  }

  // ===== Private Methods =====

  /**
   * The contents a new package shares with the version it replaces. A record that
   * points outside the skill files (a user's own upload) is left out: its object
   * goes when the user deletes the file, so the skill needs a copy of its own.
   */
  private async findKept(
    hashes: Set<string>,
    current?: Record<string, SkillResourceMeta> | null,
  ): Promise<Set<string>> {
    const shared = new Set(
      Object.values(current ?? {})
        .map((meta) => meta.fileHash)
        .filter((hash) => hashes.has(hash)),
    );
    if (shared.size === 0) return shared;
    return this.fileService.findContentsRecorded([...shared], SKILL_FILE_PREFIX);
  }

  private async storeResource(
    fileHash: string,
    virtualPath: string,
    buffer: Buffer,
  ): Promise<string> {
    // Files are read by content hash, so a version that keeps a file as it was
    // needs no copy of its own.
    if (await this.fileService.isContentStored(fileHash, SKILL_FILE_PREFIX)) {
      log('storeResource: reusing stored content hash=%s', fileHash);
      return fileHash;
    }

    const key = `${SKILL_BLOB_DIR}/${fileHash}`;
    log('storeResource: uploading to key=%s', key);

    // Determine content type from file extension
    const fileType = getMimeType(virtualPath);

    // Upload to S3 with proper content type (supports any file type, not just images)
    await this.fileService.uploadBuffer(key, buffer, fileType);
    log('storeResource: uploaded to S3 with contentType=%s', fileType);

    // Create globalFiles record only (no user files)
    log('storeResource: creating global file record hash=%s, type=%s', fileHash, fileType);

    await this.fileService.createGlobalFile({
      fileHash,
      fileType,
      metadata: { dirname: SKILL_BLOB_DIR, filename: fileHash, path: key },
      size: buffer.length,
      url: key,
    });

    log('storeResource: created global file record fileHash=%s', fileHash);
    return fileHash;
  }

  private buildTree(paths: string[]): SkillResourceTreeNode[] {
    const root: SkillResourceTreeNode[] = [];
    const nodeMap = new Map<string, SkillResourceTreeNode>();

    for (const path of [...paths].sort()) {
      const parts = path.split('/');
      let currentPath = '';
      let currentLevel = root;

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const isFile = i === parts.length - 1;
        currentPath = currentPath ? `${currentPath}/${part}` : part;

        let node = nodeMap.get(currentPath);
        if (!node) {
          node = {
            children: isFile ? undefined : [],
            name: part,
            path: currentPath,
            type: isFile ? 'file' : 'directory',
          };
          nodeMap.set(currentPath, node);
          currentLevel.push(node);
        }

        if (!isFile && node.children) {
          currentLevel = node.children;
        }
      }
    }

    return root;
  }
}
