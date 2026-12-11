import path from 'node:path';

import {
  type ClientSession,
  FsFileType,
  FsLockMode,
  type FsStreamHandle,
  StatusCode,
} from 'boxide';
import matter from 'gray-matter';

import type {
  AgentFilesInstruction,
  AgentFilesResponse,
  AgentFilesSkill,
} from './execAgentFiles';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const INSTRUCTION_FILENAMES = ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md'] as const;
const SKILL_SOURCE_PARTS: readonly [string, string][] = [
  ['.agents', 'skills'],
  ['.claude', 'skills'],
  ['.codex', 'skills'],
];
const MAX_FILE_BYTES = 64 * 1024;
const MAX_ANCESTOR_DEPTH = 32;
const MAX_SKILLS_PER_SOURCE = 150;

const isWindowsPath = (value: string) =>
  /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.includes('\\');

export const remotePathApiFor = (value: string) =>
  value && isWindowsPath(value) ? path.win32 : path.posix;

export const parseFrontmatterFields = (
  raw: string,
): { description?: string; disableModelInvocation?: boolean; name?: string } => {
  try {
    const { data } = matter(raw);
    if (!data || typeof data !== 'object') return {};
    const record = data as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : undefined;
    const description =
      typeof record.description === 'string' ? record.description.trim() : undefined;
    const disableModelInvocation = record['disable-model-invocation'] === true;
    return {
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      ...(disableModelInvocation ? { disableModelInvocation: true } : {}),
    };
  } catch {
    return {};
  }
};

const lookupChild = async (
  fs: FsStreamHandle,
  parentIno: bigint,
  name: string,
): Promise<{ ino: bigint; kind: FsFileType } | undefined> => {
  const res = await fs.request({
    case: 'lookup',
    value: { name: encoder.encode(name), parent: parentIno },
  });
  if (res.case !== 'entry' || !res.value.attr) return undefined;
  return { ino: res.value.attr.ino, kind: res.value.attr.kind };
};

const readInodeUtf8 = async (
  fs: FsStreamHandle,
  ino: bigint,
  maxIoBytes: number,
  maxBytes = MAX_FILE_BYTES,
): Promise<string | undefined> => {
  const opened = await fs.request({
    case: 'open',
    value: { flags: 0, ino, writeback: false },
  });
  if (opened.case !== 'opened') return undefined;
  const fh = opened.value.fh;
  try {
    const chunks: Uint8Array[] = [];
    let offset = 0;
    const chunkSize = Math.max(4096, Math.min(maxIoBytes || 65_536, maxBytes));
    while (offset < maxBytes) {
      const size = Math.min(chunkSize, maxBytes - offset);
      const readRes = await fs.request({
        case: 'read',
        value: { fh, ino, offset: BigInt(offset), size },
      });
      if (readRes.case !== 'data') break;
      const buf = readRes.value.data;
      if (buf.length > 0) {
        chunks.push(buf);
        offset += buf.length;
      }
      if (readRes.value.eof || buf.length === 0) break;
    }
    return decoder.decode(Buffer.concat(chunks));
  } finally {
    await fs
      .request({ case: 'release', value: { fh, ino, lockOwner: 0n } })
      .catch(() => {});
  }
};

interface DirScanResult {
  hasGit: boolean;
  instructions: AgentFilesInstruction[];
  skills: AgentFilesSkill[];
}

const scanMountedDir = async (
  fs: FsStreamHandle,
  dirPath: string,
  rootIno: bigint,
  maxIoBytes: number,
  remotePath: typeof path.posix | typeof path.win32,
): Promise<DirScanResult> => {
  const [gitEntry, instructionEntries, skillLists] = await Promise.all([
    lookupChild(fs, rootIno, '.git'),
    Promise.all(
      INSTRUCTION_FILENAMES.map(async (filename): Promise<AgentFilesInstruction | undefined> => {
        const entry = await lookupChild(fs, rootIno, filename);
        if (!entry || (entry.kind !== FsFileType.REGULAR && entry.kind !== FsFileType.SYMLINK)) {
          return undefined;
        }
        const content = await readInodeUtf8(fs, entry.ino, maxIoBytes);
        if (content === undefined) return undefined;
        return {
          content,
          path: remotePath.join(dirPath, filename),
          source: filename,
        };
      }),
    ),
    Promise.all(
      SKILL_SOURCE_PARTS.map(async ([dotDir, skillsDir]): Promise<AgentFilesSkill[]> => {
        const dotEntry = await lookupChild(fs, rootIno, dotDir);
        if (!dotEntry || dotEntry.kind !== FsFileType.DIRECTORY) return [];
        const skillsEntry = await lookupChild(fs, dotEntry.ino, skillsDir);
        if (!skillsEntry || skillsEntry.kind !== FsFileType.DIRECTORY) return [];
        const listRes = await fs.request({
          case: 'readdirplus',
          value: { ino: skillsEntry.ino, maxEntries: MAX_SKILLS_PER_SOURCE, offset: 0n },
        });
        if (listRes.case !== 'readdirplus') return [];
        const skills = await Promise.all(
          listRes.value.entries
            .filter((entry) => {
              const name = decoder.decode(entry.name);
              return (
                name &&
                !name.startsWith('.') &&
                entry.attr &&
                (entry.attr.kind === FsFileType.DIRECTORY || entry.attr.kind === FsFileType.SYMLINK)
              );
            })
            .map(async (entry): Promise<AgentFilesSkill | undefined> => {
              const name = decoder.decode(entry.name);
              const skillFile = await lookupChild(fs, entry.ino, 'SKILL.md');
              if (
                !skillFile ||
                (skillFile.kind !== FsFileType.REGULAR && skillFile.kind !== FsFileType.SYMLINK)
              ) {
                return undefined;
              }
              const raw = await readInodeUtf8(fs, skillFile.ino, maxIoBytes);
              if (raw === undefined) return undefined;
              const fields = parseFrontmatterFields(raw);
              const description = fields.description?.trim();
              if (!description || fields.disableModelInvocation) return undefined;
              return {
                description,
                name: fields.name || name,
                path: remotePath.join(dirPath, dotDir, skillsDir, name, 'SKILL.md'),
              };
            }),
        );
        return skills.filter((s): s is AgentFilesSkill => Boolean(s));
      }),
    ),
  ]);

  return {
    hasGit: Boolean(gitEntry),
    instructions: instructionEntries.filter((i): i is AgentFilesInstruction => Boolean(i)),
    skills: skillLists.flat(),
  };
};

export interface RemoteAgentFilesViaFsResult extends AgentFilesResponse {
  /** Directories scanned via RBEP `openFs`, nearest first. */
  dirs: string[];
  /** Transport mode indicator for diagnostics / comparison. */
  method: 'rbep-openFs';
}

/**
 * Turn-0 remote context discovery over RBEP `ClientSession.openFs()`:
 * reads `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, and `SKILL.md` files
 * without spawning any remote shell process (cross-OS, zero shell startup cost).
 *
 * Walks from `targetPath` up to the nearest `.git` repository root (or stops
 * cleanly if the server refuses an ancestor outside its allowed FS roots).
 */
export const readRemoteAgentFilesViaFs = async (
  client: ClientSession,
  targetPath: string,
): Promise<RemoteAgentFilesViaFsResult> => {
  const remotePath = remotePathApiFor(targetPath);
  const startDir = targetPath ? remotePath.normalize(targetPath) : '';
  const scanned: { dir: string; result: DirScanResult }[] = [];
  let current = startDir;

  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    const fs = client.openFs({
      lockMode: FsLockMode.LOCAL,
      readOnly: true,
      root: encoder.encode(current),
    });
    try {
      const mounted = await fs.mounted;
      const rootIno = mounted.root?.ino;
      if (rootIno === undefined) break;
      const result = await scanMountedDir(
        fs,
        current || '.',
        rootIno,
        mounted.maxIoBytes,
        remotePath,
      );
      scanned.push({ dir: current || '.', result });
      if (result.hasGit || !current) break;
    } catch {
      // Ancestor outside allowed roots or unreadable: stop walking upward.
      break;
    } finally {
      fs.close(StatusCode.OK, 'done');
    }

    const parent = remotePath.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  // Root first for instructions (nearest wins), nearest first for skill name dedup.
  const instructions = [...scanned].reverse().flatMap((entry) => entry.result.instructions);
  const seenSkillNames = new Set<string>();
  const skills: AgentFilesSkill[] = [];
  for (const entry of scanned) {
    for (const skill of entry.result.skills) {
      if (seenSkillNames.has(skill.name)) continue;
      seenSkillNames.add(skill.name);
      skills.push(skill);
    }
  }
  skills.sort((a, b) => a.name.localeCompare(b.name));

  return {
    dirs: scanned.map((entry) => entry.dir),
    instructions,
    method: 'rbep-openFs',
    skills,
  };
};
