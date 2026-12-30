import path from 'node:path';

import { safeMatterOptions } from '@lobechat/utils/safeMatterOptions';
import { type ClientSession, openRemoteFs, type RemoteFs } from 'boxide';
import matter from 'gray-matter';

import type { AgentFilesInstruction, AgentFilesResponse, AgentFilesSkill } from './execAgentFiles';
import { fastReadRemoteContext, supportsFastFs } from './fastFsClient';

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
    const { data } = matter(raw, safeMatterOptions);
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

interface DirScanResult {
  hasGit: boolean;
  instructions: AgentFilesInstruction[];
  skills: AgentFilesSkill[];
}

const readTextOrUndefined = async (fs: RemoteFs, relPath: string): Promise<string | undefined> => {
  try {
    return await fs.readFile(relPath, { encoding: 'utf8', maxBytes: MAX_FILE_BYTES });
  } catch {
    return undefined;
  }
};

const scanMountedDir = async (
  fs: RemoteFs,
  dirPath: string,
  remotePath: typeof path.posix | typeof path.win32,
): Promise<DirScanResult> => {
  const [hasGit, instructionEntries, skillLists] = await Promise.all([
    fs.exists('.git'),
    Promise.all(
      INSTRUCTION_FILENAMES.map(async (filename): Promise<AgentFilesInstruction | undefined> => {
        const content = await readTextOrUndefined(fs, filename);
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
        const sourceRel = `${dotDir}/${skillsDir}`;
        const entries = await fs
          .readdir(sourceRel, { maxEntries: MAX_SKILLS_PER_SOURCE, withFileTypes: true })
          .catch(() => []);
        const skills = await Promise.all(
          entries
            .filter(
              (entry) =>
                entry.name &&
                !entry.name.startsWith('.') &&
                (entry.isDirectory() || entry.isSymbolicLink()),
            )
            .map(async (entry): Promise<AgentFilesSkill | undefined> => {
              const raw = await readTextOrUndefined(fs, `${sourceRel}/${entry.name}/SKILL.md`);
              if (raw === undefined) return undefined;
              const fields = parseFrontmatterFields(raw);
              const description = fields.description?.trim();
              if (!description || fields.disableModelInvocation) return undefined;
              return {
                description,
                name: fields.name || entry.name,
                path: remotePath.join(dirPath, dotDir, skillsDir, entry.name, 'SKILL.md'),
              };
            }),
        );
        return skills.filter((s): s is AgentFilesSkill => Boolean(s));
      }),
    ),
  ]);

  return {
    hasGit,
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
 * Turn-0 remote context discovery over `boxide` `openRemoteFs()`:
 * reads `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, and `SKILL.md` files
 * without spawning any remote shell process (cross-OS, zero shell startup cost).
 *
 * Walks from `targetPath` up to the nearest `.git` repository root (or stops
 * cleanly if the server refuses an ancestor outside its allowed FS roots).
 */
export const readRemoteAgentFilesViaFs = async (
  client: ClientSession,
  targetPath: string,
  options?: {
    openFs?: (
      client: ClientSession,
      root: string,
      opts?: { readOnly?: boolean },
    ) => Promise<RemoteFs>;
  },
): Promise<RemoteAgentFilesViaFsResult> => {
  if (supportsFastFs(client)) {
    return fastReadRemoteContext<RemoteAgentFilesViaFsResult>(
      client,
      targetPath ? { path: targetPath } : {},
    );
  }

  const openFs = options?.openFs ?? openRemoteFs;
  const remotePath = remotePathApiFor(targetPath);
  const startDir = targetPath ? remotePath.normalize(targetPath) : '';
  const scanned: { dir: string; result: DirScanResult }[] = [];
  let current = startDir;

  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    let fs: RemoteFs;
    try {
      fs = await openFs(client, current, { readOnly: true });
    } catch {
      // Ancestor outside allowed roots or unreadable: stop walking upward.
      break;
    }

    try {
      const result = await scanMountedDir(fs, current || '.', remotePath);
      scanned.push({ dir: current || '.', result });
      if (result.hasGit || !current) break;
    } catch {
      break;
    } finally {
      fs.close();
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
