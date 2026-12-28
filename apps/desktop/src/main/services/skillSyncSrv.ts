import { existsSync, type FSWatcher, watch } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { deviceGatewayServerKey } from '@lobechat/device-gateway-client/endpoint';
import type {
  SkillSyncDownloadParams,
  SkillSyncEntry,
  SkillSyncOutcome,
  SkillSyncRecord,
  SkillSyncRemoveParams,
  SkillSyncSnapshot,
  SkillSyncSwitchParams,
  SkillSyncUploadParams,
} from '@lobechat/electron-client-ipc';
import { LOCAL_SKILL_AGENTS } from '@lobechat/heterogeneous-agents/localSkillAgents';

import RemoteServerConfigCtr from '@/controllers/RemoteServerConfigCtr';
import { execEmbeddedCli, withEmbeddedCliSession } from '@/modules/embeddedCli';
import { SKILL_ROOTS } from '@/modules/localSkill';
import { extractUserIdFromJwt } from '@/services/gatewayTokenFreshness';
import { createLogger } from '@/utils/logger';

import { ServiceModule } from './index';

const logger = createLogger('services:SkillSyncService');

/** Changes made in the app or on another computer are only seen by asking. */
const POLL_INTERVAL_MS = 10 * 60_000;
/** An agent or an editor writes a skill in several steps: wait for the last one. */
const SETTLE_MS = 15_000;
/** Opening the page syncs first, unless a run just started. */
const FRESH_MS = 60_000;
const CLI_TIMEOUT_MS = 5 * 60_000;
const CLI_MAX_OUTPUT = 32 * 1024 * 1024;
const HISTORY_LIMIT = 50;

const LEFT_BEHIND = new Set<SkillSyncOutcome['action']>(['blocked', 'conflict', 'failed']);

const changesOf = (outcomes: SkillSyncOutcome[]): SkillSyncRecord['changes'] =>
  outcomes.flatMap(({ action, name }) =>
    action === 'pushed'
      ? { direction: 'up' as const, name }
      : action === 'pulled'
        ? { direction: 'down' as const, name }
        : [],
  );

interface LastRun {
  account: string;
  error?: string;
  problems: SkillSyncOutcome[];
}

/** The CLI prints `[ERROR] <message>` on stderr; the command line `execFile` adds says nothing. */
const cliError = (error: unknown): Error => {
  const { killed, stderr } = error as { killed?: boolean; stderr?: string };
  if (killed) return new Error('Timed out');
  const line = stderr
    // eslint-disable-next-line no-control-regex
    ?.replaceAll(/\u001B\[[\d;]*m/g, '')
    .split('\n')
    .findLast((text) => text.includes('[ERROR]'));
  return line
    ? new Error(line.replace(/^.*\[ERROR\]\s*/, '').trim())
    : error instanceof Error
      ? error
      : new Error(String(error));
};

/**
 * Keeps skill folders and the personal library in step through the embedded `lh skill`,
 * which owns every rule about conflicts, keys and deletions.
 */
export default class SkillSyncService extends ServiceModule {
  private lastRun?: LastRun;
  private lastStartedAt = 0;
  private poll?: NodeJS.Timeout;
  /** One `lh skill` at a time: two would compare folders the other is writing. */
  private queue: Promise<unknown> = Promise.resolve();
  private settle?: NodeJS.Timeout;
  private watchers = new Map<string, FSWatcher>();

  start() {
    if (this.poll) return;
    this.poll = setInterval(() => void this.runAutoSync(), POLL_INTERVAL_MS);
    void this.runAutoSync();
  }

  destroy() {
    clearInterval(this.poll);
    this.poll = undefined;
    this.unwatch();
  }

  getSnapshot = async (): Promise<SkillSyncSnapshot> => {
    const account = await this.getAccount();
    if (!account) throw new Error('Not signed in');
    // Its end is broadcast, so the page does not wait for it here.
    if (this.isEnabled(account) && Date.now() - this.lastStartedAt > FRESH_MS)
      void this.runAutoSync();
    const entries = await this.enqueue(() => this.runCli<SkillSyncEntry[]>(['status']));
    const run = this.lastRun?.account === account ? this.lastRun : undefined;
    const { history, lastSyncedAt } = this.getRecords(account);
    return {
      agents: LOCAL_SKILL_AGENTS.flatMap(({ configDir, id }) =>
        existsSync(path.join(homedir(), configDir)) ? id : [],
      ),
      autoSync: this.isEnabled(account),
      entries,
      history,
      lastError: run?.error,
      lastSyncedAt,
      problems: run?.problems ?? [],
    };
  };

  setAutoSync = async (enabled: boolean) => {
    const account = await this.getAccount();
    if (!account) throw new Error('Not signed in');
    const others = this.app.storeManager
      .get('skillAutoSyncAccounts', [])
      .filter((item) => item !== account);
    this.app.storeManager.set('skillAutoSyncAccounts', enabled ? [...others, account] : others);
    if (enabled) {
      if (this.lastRun) this.lastRun = { ...this.lastRun, error: undefined };
      void this.runAutoSync();
    } else {
      this.lastRun = undefined;
      this.unwatch();
    }
  };

  /** One run on demand. Skills this computer never had only come along with the switch on. */
  syncNow = async (): Promise<SkillSyncOutcome[]> => {
    const account = await this.getAccount();
    if (!account) throw new Error('Not signed in');
    const outcomes = await this.runSync(account, 'manual');
    this.announceFiles(outcomes);
    return outcomes;
  };

  upload = ({ allowSecrets, dirs, force }: SkillSyncUploadParams) =>
    this.act(
      ['push', ...(allowSecrets ? ['--allow-secrets'] : []), ...(force ? ['--force'] : [])],
      dirs,
    );

  download = ({ force, ids }: SkillSyncDownloadParams) =>
    this.act(['pull', ...(force ? ['--force'] : [])], ids);

  remove = ({ dirs }: SkillSyncRemoveParams) => this.act(['remove'], dirs);

  switchAgents = ({ agents, on, onlyAbsent, skills }: SkillSyncSwitchParams) =>
    agents.length === 0
      ? Promise.resolve([])
      : this.act(
          [
            on ? 'link' : 'unlink',
            ...agents.flatMap((id) => ['--agent', id]),
            ...(!on && onlyAbsent ? ['--only-absent'] : []),
          ],
          skills,
        );

  /** Runs what the person asked for; what an earlier automatic run said about it is outdated. */
  private act = async (args: string[], targets: string[]) => {
    // Without a target the CLI takes every linked skill.
    if (targets.length === 0) return [];
    const account = await this.getAccount();
    const outcomes = await this.enqueue(() =>
      this.runCli<SkillSyncOutcome[]>([...args, '--', ...targets]),
    );
    if (this.lastRun) {
      const settled = new Set(outcomes.map(({ name }) => name));
      const problems = this.lastRun.problems.filter(({ name }) => !settled.has(name));
      this.lastRun = { ...this.lastRun, problems };
    }
    if (account) this.record(account, 'manual', outcomes);
    this.announceFiles(outcomes);
    return outcomes;
  };

  /** Uploads and downloads what changed. A skill that is only on this computer stays there. */
  private runAutoSync = async () => {
    const account = await this.getAccount();
    if (!account || !this.isEnabled(account)) {
      this.unwatch();
      return;
    }
    this.watchFolders();
    try {
      await this.runSync(account, 'auto');
    } catch (error) {
      logger.warn('Skill sync failed:', (error as Error).message);
    }
    this.app.browserManager.broadcastToAllWindows('skillSyncUpdated', undefined);
    // Also after a run that moved nothing: an edit it left behind may have started it.
    this.app.browserManager.broadcastToAllWindows('skillFilesUpdated', undefined);
  };

  /** The page compares again by itself after what it asked for; an open skill has to be told. */
  private announceFiles(outcomes: SkillSyncOutcome[]) {
    if (changesOf(outcomes).length > 0)
      this.app.browserManager.broadcastToAllWindows('skillFilesUpdated', undefined);
  }

  /** Brings every synced skill up to date, and keeps what the page says about the run. */
  private runSync = async (
    account: string,
    trigger: SkillSyncRecord['trigger'],
  ): Promise<SkillSyncOutcome[]> => {
    this.lastStartedAt = Date.now();
    try {
      const outcomes = await this.enqueue(async () => {
        const enabled = this.isEnabled(account);
        // Turned off, or signed in as someone else, while an earlier command ran.
        if ((await this.getAccount()) !== account || (trigger === 'auto' && !enabled)) return;
        return this.runCli<SkillSyncOutcome[]>(['sync', ...(enabled ? ['--include-new'] : [])]);
      });
      if (!outcomes) return [];
      const problems = outcomes.filter(({ action }) => LEFT_BEHIND.has(action));
      this.lastRun = { account, problems };
      this.record(account, trigger, outcomes, Date.now());
      logger.info(
        `Skill sync: ${changesOf(outcomes).length} changed, ${problems.length} left behind`,
      );
      return outcomes;
    } catch (error) {
      const previous = this.lastRun?.account === account ? this.lastRun : undefined;
      this.lastRun = { problems: [], ...previous, account, error: (error as Error).message };
      throw error;
    }
  };

  private getRecords(account: string): { history: SkillSyncRecord[]; lastSyncedAt?: number } {
    return this.app.storeManager.get('skillSyncRecords', {})[account] ?? { history: [] };
  }

  /** A run that changed nothing only moves the time. */
  private record(
    account: string,
    trigger: SkillSyncRecord['trigger'],
    outcomes: SkillSyncOutcome[],
    lastSyncedAt?: number,
  ) {
    const changes = changesOf(outcomes);
    if (changes.length === 0 && !lastSyncedAt) return;
    const records = this.getRecords(account);
    const history =
      changes.length > 0
        ? [{ at: Date.now(), changes, trigger }, ...records.history].slice(0, HISTORY_LIMIT)
        : records.history;
    this.app.storeManager.set('skillSyncRecords', {
      ...this.app.storeManager.get('skillSyncRecords', {}),
      [account]: { history, lastSyncedAt: lastSyncedAt ?? records.lastSyncedAt },
    });
  }

  /** Folders that do not exist yet are picked up by a later run. */
  private watchFolders() {
    for (const relative of SKILL_ROOTS) {
      const root = path.join(homedir(), relative);
      if (this.watchers.has(root)) continue;
      try {
        const watcher = watch(root, { recursive: true }, () => this.scheduleRun());
        watcher.on('error', () => {
          watcher.close();
          this.watchers.delete(root);
        });
        this.watchers.set(root, watcher);
      } catch {
        logger.debug(`Not watching ${root}: it does not exist`);
      }
    }
  }

  private unwatch() {
    clearTimeout(this.settle);
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }

  private scheduleRun() {
    clearTimeout(this.settle);
    this.settle = setTimeout(() => void this.runAutoSync(), SETTLE_MS);
  }

  private isEnabled(account: string) {
    return this.app.storeManager.get('skillAutoSyncAccounts', []).includes(account);
  }

  private async getAccount(): Promise<string | undefined> {
    const remote = this.app.getController(RemoteServerConfigCtr);
    const [token, serverUrl] = await Promise.all([
      remote.getAccessToken(),
      remote.getRemoteServerUrl(),
    ]);
    const userId = token && extractUserIdFromJwt(token);
    const serverKey = serverUrl && deviceGatewayServerKey(serverUrl);
    return userId && serverKey ? `${serverKey}#${userId}` : undefined;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  private runCli<T>([command, ...args]: string[]): Promise<T> {
    return withEmbeddedCliSession(this.app, async (env) => {
      // Never the stored login of a terminal, which may be another account.
      if (!env.LOBEHUB_JWT) throw new Error('Not signed in');
      env.LOBEHUB_WORKSPACE_ID = 'personal';
      const stdout = await execEmbeddedCli(['skill', command, '--json', ...args], {
        env,
        maxBuffer: CLI_MAX_OUTPUT,
        timeout: CLI_TIMEOUT_MS,
      }).catch((error: { stdout?: string }) => {
        // Exit code 1 with a report means some skill needs a decision.
        if (error.stdout?.trim().startsWith('[')) return error.stdout;
        throw cliError(error);
      });
      return JSON.parse(stdout) as T;
    });
  }
}
