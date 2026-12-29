import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { HeteroSessionDirPref, HeteroSessionImportSource } from '@lobechat/types';

export const HETERO_SESSION_SOURCES: HeteroSessionImportSource[] = ['claude-code', 'codex'];

/** Where each CLI keeps its transcripts. */
export const sessionsRoot = (source: HeteroSessionImportSource): string =>
  source === 'claude-code'
    ? path.join(homedir(), '.claude', 'projects')
    : path.join(homedir(), '.codex', 'sessions');

/**
 * Is `filePath` contained in `root`? The separator must come from the platform
 * (`path.sep`), not a literal "/": on Windows the resolved path is separated by
 * "\", so a hard-coded "/" boundary rejects every real transcript.
 *
 * `p` is injectable so the win32 behaviour is testable from any platform.
 */
export const isUnderRoot = (filePath: string, root: string, p: path.PlatformPath = path) =>
  p.resolve(filePath).startsWith(p.resolve(root) + p.sep);

/**
 * Sessions recorded under throwaway directories (agent probes, mkdtemp
 * scratch dirs) are ignored by default — they land in the Ignored group and
 * can be restored explicitly (which stores a `none` pref so the default
 * doesn't re-apply).
 */
const TEMP_DIR_PREFIXES = ['/tmp/', '/private/tmp/', '/private/var/folders/', '/var/folders/'];
export const isTempWorkingDirectory = (dir: string) =>
  TEMP_DIR_PREFIXES.some((prefix) => dir.startsWith(prefix)) ||
  dir === '/tmp' ||
  dir === '/private/tmp';

/** The preference that applies to a directory, stored or by default. */
export const resolveDirPref = (
  prefs: Record<string, HeteroSessionDirPref>,
  source: HeteroSessionImportSource,
  workingDirectory: string,
): 'ignored' | 'watched' | undefined => {
  const stored = prefs[`${source}::${workingDirectory}`];
  // stored 'none' = user explicitly restored a default-ignored dir
  if (stored === 'none') return undefined;
  return stored ?? (isTempWorkingDirectory(workingDirectory) ? 'ignored' : undefined);
};

/** `<sessionId>/subagents`, beside a Claude Code transcript. */
export const subagentsDirOf = (filePath: string) =>
  path.join(path.dirname(filePath), path.basename(filePath, '.jsonl'), 'subagents');

/**
 * The session a changed file belongs to: `relative` is a path under the source's root,
 * as `fs.watch` reports it. A subagent's transcript belongs to the session that ran it.
 */
export const sessionFileOfChange = (
  source: HeteroSessionImportSource,
  relative: string,
): string | undefined => {
  if (!relative.endsWith('.jsonl')) return undefined;
  const root = sessionsRoot(source);
  if (source === 'codex') return path.join(root, relative);
  const [folder, session, ...rest] = relative.split(/[/\\]/);
  if (!session) return undefined;
  if (rest.length === 0) return path.join(root, folder, session);
  return rest[0] === 'subagents' ? path.join(root, folder, `${session}.jsonl`) : undefined;
};

export interface SessionFile {
  filePath: string;
  /** last write to the transcript or to one of its subagents' */
  mtimeMs: number;
  size: number;
  source: HeteroSessionImportSource;
}

const list = (dir: string): Promise<Dirent[]> =>
  readdir(dir, { withFileTypes: true }).catch(() => []);

/** Newest write time of a session's subagent transcripts, 0 without any. */
const subagentsMtime = async (filePath: string): Promise<number> => {
  const dir = subagentsDirOf(filePath);
  const times = await Promise.all(
    (await list(dir))
      .filter(({ name }) => name.endsWith('.jsonl'))
      .map(async ({ name }) => (await stat(path.join(dir, name)).catch(() => undefined))?.mtimeMs),
  );
  return Math.max(0, ...times.map((time) => time ?? 0));
};

/** One session file, or undefined when it is gone. */
export const statSessionFile = async (
  source: HeteroSessionImportSource,
  filePath: string,
): Promise<SessionFile | undefined> => {
  const info = await stat(filePath).catch(() => undefined);
  if (!info?.isFile()) return undefined;
  const mtimeMs =
    source === 'claude-code'
      ? Math.max(info.mtimeMs, await subagentsMtime(filePath))
      : info.mtimeMs;
  return { filePath, mtimeMs, size: info.size, source };
};

/**
 * Every transcript of a source by size and time only, newest first. Reads no content:
 * thousands of sessions take about a second.
 */
export const listSessionFiles = async (
  source: HeteroSessionImportSource,
): Promise<SessionFile[]> => {
  const files: SessionFile[] = [];
  // Claude Code: <encoded-cwd>/<sessionId>.jsonl; Codex: YYYY/MM/DD/rollout-*.jsonl
  const walk = async (dir: string, depth: number) => {
    const entries = await list(dir);
    const found = await Promise.all(
      entries
        .filter((entry) => entry.name.endsWith('.jsonl') && !entry.isDirectory())
        .map((entry) => statSessionFile(source, path.join(dir, entry.name))),
    );
    files.push(...found.filter((file) => file !== undefined));
    if (depth === 0) return;
    for (const entry of entries)
      // A linked project folder counts too; listing anything else gives nothing.
      if (entry.isDirectory() || entry.isSymbolicLink())
        await walk(path.join(dir, entry.name), depth - 1);
  };
  await walk(sessionsRoot(source), source === 'claude-code' ? 1 : 3);
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
};
