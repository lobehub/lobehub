import { createHash } from 'node:crypto';
import { existsSync, type FSWatcher, watch } from 'node:fs';
import path from 'node:path';

import { deviceGatewayServerKey } from '@lobechat/device-gateway-client/endpoint';
import type {
  HeteroSessionSyncConfig,
  HeteroSessionSyncState,
  HeteroSessionSyncTarget,
  HeteroSessionSyncUpdate,
} from '@lobechat/electron-client-ipc';
import { splitImportPayload, takeNewMessages } from '@lobechat/heterogeneous-agents/importPayload';
import { isProgrammaticSession } from '@lobechat/heterogeneous-agents/transcript';
import type {
  HeteroSessionImportPayload,
  HeteroSessionImportResult,
  HeteroSessionImportSource,
  HeteroSessionImportStatus,
} from '@lobechat/types';

import { userDataDir } from '@/const/dir';
import {
  callLambdaMutation,
  callLambdaQuery,
  LambdaCallError,
} from '@/controllers/gatewayDeviceServerCalls';
import RemoteServerConfigCtr from '@/controllers/RemoteServerConfigCtr';
import {
  HETERO_SESSION_SOURCES,
  listSessionFiles,
  resolveDirPref,
  type SessionFile,
  sessionFileOfChange,
  sessionsRoot,
  statSessionFile,
} from '@/modules/heteroSession/files';
import {
  isFinallySkipped,
  type SessionProgress,
  type SessionSkipReason,
  SyncProgress,
} from '@/modules/heteroSession/progress';
import { readSession, readSessionHead } from '@/modules/heteroSession/read';
import { extractUserIdFromJwt, resolveFreshPersonalToken } from '@/services/gatewayTokenFreshness';
import { createLogger } from '@/utils/logger';

import { ServiceModule } from './index';

const logger = createLogger('services:HeteroSessionSyncService');

/** `fs.watch` misses events now and then; comparing sizes and times is cheap. */
const RELIST_INTERVAL_MS = 10 * 60_000;
/** A CLI writes a reply in several steps: wait for the last one. */
const QUIET_MS = 30_000;
/** A turn that stopped half-way this long ago was abandoned, or waits for the person. */
const SETTLED_MS = 10 * 60_000;
/** Reading one this long after every reply would keep the computer busy. */
const LARGE_FILE_BYTES = 64 * 1024 * 1024;
/** Between two uploads, so a long history never crowds out the rest of the app. */
const UPLOAD_GAP_MS = 1000;
const UPLOAD_TIMEOUT_MS = 120_000;
const SAVE_INTERVAL_MS = 5000;
const BROADCAST_INTERVAL_MS = 1000;
const MAX_ATTEMPTS = 5;
const MAX_WAIT_MS = 30 * 60_000;
/** This many sessions refused in a row is the server's trouble, not theirs. */
const FAILURES_BEFORE_PAUSE = 3;

const DEFAULT_CONFIG: HeteroSessionSyncConfig = {
  enabled: false,
  includeHistory: true,
  targets: {},
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const backoff = (attempts: number) => Math.min(30_000 * 2 ** (attempts - 1), MAX_WAIT_MS);

/** Nothing is wrong with the session: the same upload works later. */
class ServerNotReadyError extends Error {}

const TRANSIENT_STATUS = new Set([401, 408, 429, 502, 503, 504]);

interface ActiveSync {
  account: string;
  config: HeteroSessionSyncConfig;
  progress: SyncProgress;
}

interface DueSession {
  dueAt: number;
  mtimeMs: number;
  source: HeteroSessionImportSource;
}

/**
 * Brings the Claude Code and Codex sessions of this computer into LobeHub as they grow.
 *
 * Folders are compared by size and time, never read as a whole. What changed is read one
 * session at a time, newest first, and only the messages the server does not have go up.
 */
export default class HeteroSessionSyncService extends ServiceModule {
  private broadcastTimer?: NodeJS.Timeout;
  private due = new Map<string, DueSession>();
  private error?: string;
  /** Refused sessions since the last one that went through. */
  private failuresInRow = 0;
  private lastSavedAt = 0;
  private lastSyncedAt?: number;
  private listNeeded = false;
  private opened?: { account: string; progress: Promise<SyncProgress> };
  private pausedUntil = 0;
  private pauses = 0;
  private relistTimer?: NodeJS.Timeout;
  private running = false;
  /** What LobeHub has, by account and Workspace; only for the length of one run. */
  private statuses = new Map<string, Promise<HeteroSessionImportStatus>>();
  private timer?: NodeJS.Timeout;
  private unavailable = new Set<HeteroSessionImportSource>();
  private watchers = new Map<HeteroSessionImportSource, FSWatcher>();

  start() {
    if (this.relistTimer) return;
    this.relistTimer = setInterval(this.relist, RELIST_INTERVAL_MS);
    this.relist();
  }

  destroy() {
    clearInterval(this.relistTimer);
    this.relistTimer = undefined;
    clearTimeout(this.broadcastTimer);
    this.broadcastTimer = undefined;
    this.stop();
  }

  getState = async (): Promise<HeteroSessionSyncState> => {
    const account = await this.getAccount();
    const config = this.getConfig(account);
    const sessions = account ? (await this.open(account)).values() : [];
    return {
      config,
      error: this.error,
      failures: sessions.flatMap(({ error, filePath, title }) =>
        error ? { error, filePath, title } : [],
      ),
      found: HETERO_SESSION_SOURCES.filter((source) => existsSync(sessionsRoot(source))),
      lastSyncedAt: this.lastSyncedAt,
      pending: this.due.size,
      synced: sessions.filter(({ skipped, topicId }) => topicId && !skipped).length,
      syncing: this.running,
      unavailable: [...this.unavailable],
    };
  };

  updateConfig = async (update: HeteroSessionSyncUpdate): Promise<HeteroSessionSyncState> => {
    const account = await this.getAccount();
    if (!account) throw new Error('Not signed in');
    const previous = this.getConfig(account);
    const config: HeteroSessionSyncConfig = {
      ...previous,
      ...update,
      ...(update.enabled && !previous.enabled ? { enabledAt: Date.now() } : {}),
    };
    this.app.storeManager.set('heteroSessionSync', {
      ...this.app.storeManager.get('heteroSessionSync', {}),
      [account]: config,
    });
    const progress = await this.open(account);
    progress.forgetSettingSkips();
    progress.forgetFailures();
    this.unavailable.clear();
    this.goOn();
    return this.getState();
  };

  retry = async () => {
    const account = await this.getAccount();
    if (!account) throw new Error('Not signed in');
    (await this.open(account)).forgetFailures();
    this.unavailable.clear();
    this.goOn();
  };

  dirPrefsChanged() {
    void this.opened?.progress.then((progress) => {
      progress.forgetSettingSkips();
      this.relist();
    });
  }

  private goOn() {
    this.pausedUntil = 0;
    this.pauses = 0;
    this.error = undefined;
    // Waiting times came from the failures; a listing sets them again.
    this.due.clear();
    this.relist();
  }

  private relist = () => {
    this.listNeeded = true;
    this.wake(Date.now());
  };

  /** One run at a time; a run looks at `due` and `listNeeded` again before it ends. */
  private wake(at: number) {
    if (this.running || !this.relistTimer) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), Math.max(0, at - Date.now()));
  }

  private stop() {
    clearTimeout(this.timer);
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    this.due.clear();
  }

  private run = async () => {
    this.running = true;
    let active: ActiveSync | undefined;
    try {
      while (this.relistTimer) {
        // Asked again before every session: the person may have signed out or switched it off.
        active = await this.activate();
        if (!active) break;
        if (this.listNeeded) await this.list(active);
        const next = this.takeNextDue();
        if (!next) break;
        await this.handle(active, next.filePath, next.source);
        await this.save(active.progress);
      }
    } catch (error) {
      logger.error('Session sync stopped:', error);
    }
    this.statuses.clear();
    await this.opened?.progress
      .then((progress) => progress.save())
      .catch((error) => logger.warn('Session sync progress was not saved:', error));
    this.running = false;
    this.announce();
    if (!active) return this.stop();
    if (this.listNeeded) return this.wake(Date.now());
    const dueAt = Math.min(...[...this.due.values()].map((session) => session.dueAt));
    if (Number.isFinite(dueAt)) this.wake(Math.max(dueAt, this.pausedUntil));
  };

  private async activate(): Promise<ActiveSync | undefined> {
    const account = await this.getAccount();
    const config = this.getConfig(account);
    if (!account || !config.enabled) return undefined;
    if (this.opened?.account !== account) {
      this.due.clear();
      this.unavailable.clear();
      this.listNeeded = true;
    }
    const progress = await this.open(account);
    this.watchFolders(config);
    return { account, config, progress };
  }

  private open(account: string): Promise<SyncProgress> {
    if (this.opened?.account !== account) {
      const name = createHash('sha256').update(account).digest('hex').slice(0, 32);
      const file = path.join(userDataDir, 'hetero-session-sync', `${name}.json`);
      this.opened = { account, progress: SyncProgress.load(file) };
    }
    return this.opened.progress;
  }

  private async list({ config, progress }: ActiveSync) {
    this.listNeeded = false;
    for (const source of HETERO_SESSION_SOURCES) {
      if (!config.targets[source] || this.unavailable.has(source)) continue;
      const files = await listSessionFiles(source);
      progress.keepOnly(new Set(files.map((file) => file.filePath)), sessionsRoot(source));
      for (const { filePath, mtimeMs, size } of files) {
        const known = progress.get(filePath);
        const changed = known?.size !== size || known.mtimeMs !== mtimeMs;
        if (this.due.has(filePath) || isFinallySkipped(known) || !(changed || known?.open))
          continue;
        this.due.set(filePath, { dueAt: Date.now(), mtimeMs, source });
      }
    }
    logger.info(`Session sync: ${this.due.size} sessions to look at`);
    this.announce();
  }

  private takeNextDue() {
    const now = Date.now();
    if (now < this.pausedUntil) return undefined;
    let next: (DueSession & { filePath: string }) | undefined;
    for (const [filePath, session] of this.due)
      if (session.dueAt <= now && (!next || session.mtimeMs > next.mtimeMs))
        next = { ...session, filePath };
    if (next) this.due.delete(next.filePath);
    return next;
  }

  private async handle(active: ActiveSync, filePath: string, source: HeteroSessionImportSource) {
    const target = active.config.targets[source];
    const file = await statSessionFile(source, filePath);
    const known = active.progress.get(filePath);
    if (!target || !file || this.unavailable.has(source) || isFinallySkipped(known)) return;

    const { mtimeMs } = file;
    const quietAt = mtimeMs + (file.size > LARGE_FILE_BYTES ? SETTLED_MS : QUIET_MS);
    // A clock set back must not hold a session for ever.
    if (Date.now() < quietAt && mtimeMs <= Date.now())
      return void this.due.set(filePath, { dueAt: quietAt, mtimeMs, source });

    const settledAt = mtimeMs + SETTLED_MS;
    try {
      const progress = await this.syncSession(active, target, file, known, Date.now() >= settledAt);
      active.progress.set(filePath, { mtimeMs, size: file.size, ...progress });
      if (progress.open) this.due.set(filePath, { dueAt: settledAt, mtimeMs, source });
    } catch (error) {
      this.fail(active, file, known, error as Error);
    }
    this.announce();
  }

  /** Reads one session and uploads what is new. Answers with what to remember about it. */
  private async syncSession(
    active: ActiveSync,
    target: HeteroSessionSyncTarget,
    { filePath, source }: SessionFile,
    known: SessionProgress | undefined,
    settled: boolean,
  ): Promise<Omit<SessionProgress, 'mtimeMs' | 'size'>> {
    const position = known?.position;
    if (!position) {
      const skipped = await this.skipByHead(active.config, source, filePath);
      if (skipped) return { skipped };
    }

    const { payload, resumedInLobeHub } = await readSession(source, filePath);
    if (!payload) return { skipped: 'empty' };
    const remember = { position, title: payload.title, topicId: known?.topicId };
    if (this.isIgnored(source, payload.workingDirectory))
      return { ...remember, skipped: 'ignored' };
    if (resumedInLobeHub) return { ...remember, skipped: 'continued' };

    const fresh = takeNewMessages(payload, position, settled);
    if (!fresh.payload) return { ...remember, open: fresh.open, position: fresh.position };

    if (!known) {
      const status = await this.getStatus(active.account, target.workspaceId);
      if (status.linked.includes(payload.sessionId)) return { ...remember, skipped: 'linked' };
      const imported = status.imported.find((item) => item.topicClientId === payload.topicClientId);
      const { sourceEndAt, threads } = fresh.payload;
      // `sourceEndAt` says nothing about subagent threads, so a session with any goes up again:
      // the server leaves out what it has.
      if (imported && !threads && sourceEndAt && imported.sourceEndAt === sourceEndAt)
        return { ...remember, position: fresh.position, topicId: imported.topicId };
    }

    const result = await this.upload(
      active.account,
      target,
      fresh.payload,
      Boolean(position) || known?.skipped === 'trashed',
    );
    if (result.skippedReason) return { ...remember, skipped: result.skippedReason };
    this.lastSyncedAt = Date.now();
    return {
      open: fresh.open,
      position: fresh.position,
      title: payload.title,
      topicId: result.topicId,
    };
  }

  private async skipByHead(
    config: HeteroSessionSyncConfig,
    source: HeteroSessionImportSource,
    filePath: string,
  ): Promise<SessionSkipReason | undefined> {
    const head = await readSessionHead(source, filePath);
    if (!head) return 'empty';
    if (isProgrammaticSession(head)) return 'programmatic';
    if (this.isIgnored(source, head.workingDirectory)) return 'ignored';
    const startedAt = head.startAt ? Date.parse(head.startAt) : 0;
    return !config.includeHistory && startedAt < (config.enabledAt ?? 0) ? 'history' : undefined;
  }

  private isIgnored(source: HeteroSessionImportSource, workingDirectory?: string) {
    const prefs = this.app.storeManager.get('heteroSessionDirPrefs', {});
    return !!workingDirectory && resolveDirPref(prefs, source, workingDirectory) === 'ignored';
  }

  private async upload(
    account: string,
    { agentId, workspaceId }: HeteroSessionSyncTarget,
    payload: HeteroSessionImportPayload,
    continues: boolean,
  ): Promise<HeteroSessionImportResult> {
    let result: HeteroSessionImportResult | undefined;
    // In order: a later part hangs below messages of an earlier one.
    for (const [index, session] of splitImportPayload(payload).entries()) {
      const results = await this.callServer(account, (auth) =>
        callLambdaMutation<HeteroSessionImportResult[]>(
          'topic.importHeteroSessions',
          { agentId, automatic: { continues: continues || index > 0 }, sessions: [session] },
          auth,
          workspaceId,
          UPLOAD_TIMEOUT_MS,
        ),
      );
      result = results?.[0];
      if (!result) throw new Error('The server gave no result');
      this.pauses = 0;
      this.failuresInRow = 0;
      this.error = undefined;
      await delay(UPLOAD_GAP_MS);
      if (result.skippedReason) break;
    }
    return result!;
  }

  private getStatus(account: string, workspaceId?: string) {
    const key = `${account}/${workspaceId ?? ''}`;
    const cached = this.statuses.get(key);
    if (cached) return cached;
    const status = this.callServer(account, (auth) =>
      callLambdaQuery<HeteroSessionImportStatus>(
        'topic.getHeteroSessionImportStatus',
        auth,
        workspaceId,
      ),
    ).then((value) => value ?? { imported: [], linked: [] });
    this.statuses.set(key, status);
    status.catch(() => this.statuses.delete(key));
    return status;
  }

  private async callServer<T>(
    account: string,
    call: (auth: { serverUrl: string; token: string }) => Promise<T>,
  ): Promise<T> {
    const remote = this.app.getController(RemoteServerConfigCtr);
    const token = await resolveFreshPersonalToken({
      logger,
      tokenProvider: () => remote.getAccessToken(),
      tokenRefresher: () => remote.refreshAccessToken(),
    });
    const serverUrl = await remote.getRemoteServerUrl();
    // Never one account's sessions with another one's sign-in.
    if (!token || !serverUrl || this.accountOf(token, serverUrl) !== account)
      throw new ServerNotReadyError('Not signed in');
    try {
      return await call({ serverUrl, token });
    } catch (error) {
      if (error instanceof LambdaCallError && !TRANSIENT_STATUS.has(error.status)) throw error;
      throw new ServerNotReadyError((error as Error).message);
    }
  }

  private fail(
    { progress }: ActiveSync,
    { filePath, mtimeMs, size, source }: SessionFile,
    known: SessionProgress | undefined,
    error: Error,
  ) {
    logger.warn(`Session sync failed for ${path.basename(filePath)}:`, error.message);

    if (error instanceof ServerNotReadyError) {
      this.pause(error.message);
      // Behind the others, in case this session is what the server chokes on.
      const dueAt = this.pausedUntil + backoff(1);
      this.due.set(filePath, { dueAt, mtimeMs, source });
      return;
    }
    if (error instanceof LambdaCallError && (error.status === 403 || error.status === 404)) {
      this.unavailable.add(source);
      for (const [other, session] of this.due)
        if (session.source === source) this.due.delete(other);
      return;
    }

    const attempts = (known?.attempts ?? 0) + 1;
    // Not `open`: the retries below are the only ones, a listing must not add more.
    progress.set(filePath, {
      ...known,
      attempts,
      error: error.message,
      mtimeMs,
      open: false,
      size,
    });
    if (attempts < MAX_ATTEMPTS)
      this.due.set(filePath, { dueAt: Date.now() + backoff(attempts), mtimeMs, source });
    this.failuresInRow += 1;
    if (this.failuresInRow >= FAILURES_BEFORE_PAUSE) this.pause(error.message);
  }

  private pause(reason: string) {
    this.pauses += 1;
    this.pausedUntil = Date.now() + backoff(this.pauses);
    this.error = reason;
  }

  /** A folder that does not exist yet is picked up by a later listing. */
  private watchFolders({ targets }: HeteroSessionSyncConfig) {
    for (const source of HETERO_SESSION_SOURCES) {
      if (!targets[source]) {
        this.watchers.get(source)?.close();
        this.watchers.delete(source);
        continue;
      }
      if (this.watchers.has(source)) continue;
      try {
        const watcher = watch(sessionsRoot(source), { recursive: true }, (_event, name) => {
          if (name) void this.onChange(source, name);
        });
        watcher.on('error', () => {
          watcher.close();
          this.watchers.delete(source);
        });
        this.watchers.set(source, watcher);
      } catch {
        logger.debug(`Not watching ${source}: it has no session folder`);
      }
    }
  }

  private async onChange(source: HeteroSessionImportSource, name: string) {
    const filePath = sessionFileOfChange(source, name);
    const progress = await this.opened?.progress;
    // LobeHub's own runs write to these folders all the time.
    if (!filePath || !progress || isFinallySkipped(progress.get(filePath))) return;
    if (!this.watchers.has(source) || this.unavailable.has(source)) return;
    const now = Date.now();
    this.due.set(filePath, { dueAt: now + QUIET_MS, mtimeMs: now, source });
    this.wake(
      Math.max(this.pausedUntil, Math.min(...[...this.due.values()].map(({ dueAt }) => dueAt))),
    );
  }

  private getConfig(account?: string): HeteroSessionSyncConfig {
    const stored = account && this.app.storeManager.get('heteroSessionSync', {})[account];
    return stored || DEFAULT_CONFIG;
  }

  private async getAccount(): Promise<string | undefined> {
    const remote = this.app.getController(RemoteServerConfigCtr);
    const [token, serverUrl] = await Promise.all([
      remote.getAccessToken(),
      remote.getRemoteServerUrl(),
    ]);
    return token && serverUrl ? this.accountOf(token, serverUrl) : undefined;
  }

  private accountOf(token: string, serverUrl: string) {
    const userId = extractUserIdFromJwt(token);
    const serverKey = deviceGatewayServerKey(serverUrl);
    return userId && serverKey ? `${serverKey}#${userId}` : undefined;
  }

  private async save(progress: SyncProgress) {
    if (Date.now() - this.lastSavedAt < SAVE_INTERVAL_MS) return;
    this.lastSavedAt = Date.now();
    await progress.save();
  }

  /** At most once a second: a first sync goes over thousands of sessions. */
  private announce() {
    this.broadcastTimer ??= setTimeout(() => {
      this.broadcastTimer = undefined;
      this.app.browserManager.broadcastToAllWindows('heteroSessionSyncUpdated', undefined);
    }, BROADCAST_INTERVAL_MS);
  }
}
