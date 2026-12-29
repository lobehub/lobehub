import { readFile } from 'node:fs/promises';

import type {
  HeteroSessionSyncState,
  HeteroSessionSyncUpdate,
} from '@lobechat/electron-client-ipc';
import {
  parseClaudeCodeSessionDigest,
  parseCodexSessionDigest,
} from '@lobechat/heterogeneous-agents/transcript';
import type {
  HeteroSessionDigest,
  HeteroSessionDirGroup,
  HeteroSessionDirPref,
  HeteroSessionImportPayload,
  HeteroSessionImportSource,
  HeteroSessionScanResult,
} from '@lobechat/types';

import {
  HETERO_SESSION_SOURCES,
  isTempWorkingDirectory,
  isUnderRoot,
  listSessionFiles,
  resolveDirPref,
  sessionsRoot,
} from '@/modules/heteroSession/files';
import { readSession } from '@/modules/heteroSession/read';
import HeteroSessionSyncService from '@/services/heteroSessionSyncSrv';
import { createLogger } from '@/utils/logger';

import { ControllerModule, IpcMethod } from './index';

const logger = createLogger('controllers:HeteroSessionCtr');

/**
 * HeteroSessionController
 *
 * Discovers local CLI agent transcripts (Claude Code / Codex) and turns them
 * into normalized import payloads for `topic.importHeteroSessions`.
 *
 * Grouping is keyed by the RESOLVED workingDirectory, not the storage folder:
 * a session started in the main repo and switched into a worktree is stored
 * under the worktree slug folder while its cwd still points at the main repo,
 * so several storage folders can map onto one cwd.
 */
export default class HeteroSessionController extends ControllerModule {
  static override readonly groupName = 'heteroSession';

  private get syncService() {
    return this.app.getService(HeteroSessionSyncService);
  }

  afterFirstFrame() {
    this.syncService.start();
  }

  /**
   * Full scan of both CLI transcript roots. Per-file failures land in
   * `errors` instead of failing the scan.
   */
  @IpcMethod()
  async listLocalSessions(): Promise<HeteroSessionScanResult> {
    const errors: string[] = [];
    const groups = new Map<string, HeteroSessionDirGroup>();

    const addDigest = (source: HeteroSessionImportSource, digest: HeteroSessionDigest) => {
      if (!digest.workingDirectory) return;
      const key = `${source}::${digest.workingDirectory}`;
      const group = groups.get(key) ?? {
        isGit: false,
        sessionCount: 0,
        sessions: [],
        source,
        totalTokens: 0,
        workingDirectory: digest.workingDirectory,
      };
      group.sessionCount++;
      group.totalTokens += digest.tokens ?? 0;
      group.isGit ||= Boolean(digest.gitBranch);
      group.sessions.push(digest);
      groups.set(key, group);
    };

    for (const { filePath, source } of (
      await Promise.all(HETERO_SESSION_SOURCES.map(listSessionFiles))
    ).flat()) {
      try {
        const content = await readFile(filePath, 'utf8');
        const digest =
          source === 'codex'
            ? parseCodexSessionDigest(content, filePath)
            : parseClaudeCodeSessionDigest(content, filePath);
        if (digest) addDigest(source, digest);
      } catch (error) {
        errors.push(`${filePath}: ${(error as Error).message}`);
      }
    }

    const dirPrefs = this.app.storeManager.get('heteroSessionDirPrefs', {});
    const result = [...groups.values()]
      .map((group) => {
        group.sessions.sort((a, b) => (b.endAt ?? '').localeCompare(a.endAt ?? ''));
        const pref = resolveDirPref(dirPrefs, group.source, group.workingDirectory);
        return pref ? { ...group, dirPref: pref } : group;
      })
      .sort((a, b) => b.sessionCount - a.sessionCount);

    logger.debug(
      `scanned ${result.reduce((s, g) => s + g.sessionCount, 0)} sessions in ${result.length} dirs (${errors.length} errors)`,
    );
    return { errors, groups: result };
  }

  /**
   * Parse one transcript into the normalized import payload. For Claude Code,
   * subagent transcripts under `<sessionId>/subagents/` are attached as threads.
   */
  @IpcMethod()
  async readLocalSession(params: {
    filePath: string;
    source: HeteroSessionImportSource;
  }): Promise<HeteroSessionImportPayload | null> {
    const { filePath, source } = params;
    const root = sessionsRoot(source);
    // IPC-exposed file read — only transcripts under the CLI roots are readable
    if (!isUnderRoot(filePath, root)) {
      throw new Error(`refusing to read transcript outside ${root}`);
    }

    return (await readSession(source, filePath)).payload;
  }

  @IpcMethod()
  async getDirPrefs(): Promise<Record<string, HeteroSessionDirPref>> {
    return this.app.storeManager.get('heteroSessionDirPrefs', {});
  }

  /**
   * Set or clear (pref = null) the preference of one directory,
   * keyed by `${source}::${workingDirectory}`. Clearing a default-ignored
   * (temp) directory stores `none` so the default doesn't re-apply.
   */
  @IpcMethod()
  async setDirPref(params: { key: string; pref: HeteroSessionDirPref | null }): Promise<void> {
    const prefs = { ...this.app.storeManager.get('heteroSessionDirPrefs', {}) };
    const workingDirectory = params.key.split('::')[1] ?? '';
    if (params.pref) prefs[params.key] = params.pref;
    else if (isTempWorkingDirectory(workingDirectory)) prefs[params.key] = 'none';
    else delete prefs[params.key];
    this.app.storeManager.set('heteroSessionDirPrefs', prefs);
    this.syncService.dirPrefsChanged();
  }

  @IpcMethod()
  async getSyncState(): Promise<HeteroSessionSyncState> {
    return this.syncService.getState();
  }

  /** Switches the background sync on or off, or says where the sessions go. */
  @IpcMethod()
  async updateSyncConfig(update: HeteroSessionSyncUpdate): Promise<HeteroSessionSyncState> {
    return this.syncService.updateConfig(update);
  }

  /** Tries the sessions that failed, and whatever waits, again now. */
  @IpcMethod()
  async retrySync(): Promise<void> {
    await this.syncService.retry();
  }
}
