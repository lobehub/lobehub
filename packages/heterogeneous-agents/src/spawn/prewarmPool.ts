import type { ChildProcess } from 'node:child_process';

import {
  HETERO_PREWARM_CLAIM_READY_LINE,
  HETERO_PREWARM_MAX_LIFETIME_MS,
  HETERO_PREWARM_TTL_MS,
  type HeteroPrewarmIdentity,
  type HeteroPrewarmStdinMessage,
} from '../protocol/prewarm';

/**
 * Everything that shapes how a prewarmed `lh hetero exec` starts Claude Code.
 * A spare serves a dispatch only when the dispatch would start it the same
 * way; the run's identity and prompt are not part of it (the claim carries
 * them).
 */
export interface PrewarmSpareSpec {
  /** Resolved `lh hetero exec` wrapper args (model, extra CLI args). */
  args: readonly string[];
  /** Claude Code entrypoint label the host sets in the wrapper env. */
  claudeCodeEntrypoint?: string;
  cwd: string;
  permissionMode?: string;
  resumeSessionId?: string;
  /** The agent's core instruction: a launch arg, so a spare must start with the dispatch's. */
  systemPrompt?: string;
}

/** Equal for two specs exactly when a spare of one may serve the other. */
export const prewarmSpecKey = (spec: PrewarmSpareSpec): string =>
  JSON.stringify([
    spec.cwd,
    spec.resumeSessionId ?? null,
    spec.permissionMode ?? null,
    spec.claudeCodeEntrypoint ?? null,
    [...spec.args],
    spec.systemPrompt ?? null,
  ]);

export interface HeteroPrewarmPoolOptions {
  /** How long a claim may take to be acknowledged before the run goes cold. */
  claimTimeoutMs?: number;
  log?: (message: string) => void;
  /** Spares kept at once; the least recently used one is dropped past it. */
  maxSpares?: number;
  /**
   * Start `lh hetero exec --prewarm` for `spec`, with stdin and stdout piped.
   * Its own wait (`--prewarm-ttl-ms`) must be `ttlMs`.
   */
  spawnSpare: (spec: PrewarmSpareSpec) => ChildProcess;
  /** Where a spare's stdout goes, the ready line included (default: dropped). */
  stdout?: NodeJS.WritableStream;
  /** The spare's own wait for a claim (`HETERO_PREWARM_TTL_MS`). */
  ttlMs?: number;
}

export type HeteroPrewarmWarmResult = 'kept' | 'started';

interface Spare {
  child: ChildProcess;
  /** The pool stops offering it here: before the wrapper's own deadline. */
  claimableUntil: number;
  key: string;
  lastUsedAt: number;
  startedAt: number;
  timer?: ReturnType<typeof setTimeout>;
  topicId?: string;
}

/**
 * Margin between the pool's view of a spare and the wrapper's own deadlines: a
 * claim never races the wrapper exiting on its own.
 */
const DEADLINE_MARGIN_MS = 5000;

/**
 * How long a dropped spare gets to stop on its own before its process group is
 * signalled: MCP servers and hooks Claude Code started can outlive the wrapper.
 */
const DROP_GRACE_MS = 5000;

/**
 * Prewarmed `lh hetero exec` wrappers waiting for their run on this device.
 *
 * A spare is used at most once: a claim removes it from the pool before
 * anything is written to it, so two dispatches never get the same one. The
 * wrapper acknowledges a claim with `HETERO_PREWARM_CLAIM_READY_LINE` once the
 * run's identity is bound; a claim not acknowledged in time kills the spare
 * and resolves `undefined`, and the caller spawns the run cold.
 *
 * Dropping a spare ends its stdin, so the wrapper stops its agent and exits;
 * whatever of its process group is left after `DROP_GRACE_MS` is signalled.
 */
export class HeteroPrewarmPool {
  private readonly claimTimeoutMs: number;
  private readonly log: (message: string) => void;
  private readonly maxSpares: number;
  private readonly spares = new Map<ChildProcess, Spare>();
  private readonly spawnSpare: HeteroPrewarmPoolOptions['spawnSpare'];
  private readonly stdout?: NodeJS.WritableStream;
  private readonly ttlMs: number;

  constructor(options: HeteroPrewarmPoolOptions) {
    this.claimTimeoutMs = options.claimTimeoutMs ?? 5000;
    this.log = options.log ?? (() => {});
    this.maxSpares = options.maxSpares ?? 2;
    this.spawnSpare = options.spawnSpare;
    this.stdout = options.stdout;
    this.ttlMs = options.ttlMs ?? HETERO_PREWARM_TTL_MS;
  }

  get size(): number {
    return this.spares.size;
  }

  /**
   * Have a spare for `spec` ready: keep the matching one alive, or start one.
   * `topicId` names the conversation it is for, so `dropTopic` can retire it.
   */
  warm(spec: PrewarmSpareSpec, topicId?: string): HeteroPrewarmWarmResult {
    const key = prewarmSpecKey(spec);
    const now = Date.now();
    const existing = [...this.spares.values()].find(
      (spare) => spare.key === key && now < spare.claimableUntil,
    );
    if (existing) {
      this.write(existing.child, { type: 'keepalive' });
      existing.lastUsedAt = now;
      existing.topicId = topicId ?? existing.topicId;
      this.arm(existing, now);
      return 'kept';
    }

    while (this.spares.size >= this.maxSpares) {
      const oldest = [...this.spares.values()].sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
      this.drop(oldest, 'evicted');
    }

    const child = this.spawnSpare(spec);
    this.write(child, { systemPrompt: spec.systemPrompt, type: 'init' });
    const spare: Spare = {
      child,
      claimableUntil: 0,
      key,
      lastUsedAt: now,
      startedAt: now,
      topicId,
    };
    this.spares.set(child, spare);
    this.arm(spare, now);
    // The ready line is the pool's protocol, not the wrapper's output.
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').replace(`${HETERO_PREWARM_CLAIM_READY_LINE}\n`, '');
      if (text) this.stdout?.write(text);
    });
    // stdin closes with the child; a write after it must not throw unhandled.
    child.stdin?.on('error', () => {});
    child.once('exit', () => this.forget(child));
    child.once('error', (error) => {
      this.log(`prewarm spare failed to start: ${error.message}`);
      this.forget(child);
    });
    return 'started';
  }

  /**
   * Hand a run to a spare matching `spec`. Resolves the wrapper process once
   * it acknowledged the claim, or `undefined` when there is no usable spare.
   */
  async claim(
    spec: PrewarmSpareSpec,
    run: { identity: HeteroPrewarmIdentity; input: unknown },
  ): Promise<ChildProcess | undefined> {
    const key = prewarmSpecKey(spec);
    const now = Date.now();
    const spare = [...this.spares.values()].find(
      (candidate) => candidate.key === key && now < candidate.claimableUntil,
    );
    if (!spare) return undefined;
    this.forget(spare.child);

    const { child } = spare;
    const ready = this.waitForReady(child);
    this.write(child, { ...run, type: 'claim' });
    child.stdin?.end();
    if (await ready) return child;

    this.log(`prewarm spare (pid=${child.pid}) did not acknowledge its claim; spawning cold`);
    killGroup(child);
    return undefined;
  }

  /** Retire spares for `topicId`: a run there makes their session out of date. */
  dropTopic(topicId: string, except?: ChildProcess): void {
    for (const spare of this.spares.values()) {
      if (spare.topicId === topicId && spare.child !== except) this.drop(spare, 'topic ran');
    }
  }

  /** Drop every spare (the host is shutting down). */
  dispose(): void {
    for (const spare of this.spares.values()) this.drop(spare, 'host stopping');
  }

  private arm(spare: Spare, now: number) {
    clearTimeout(spare.timer);
    spare.claimableUntil = Math.min(
      now + this.ttlMs - DEADLINE_MARGIN_MS,
      spare.startedAt + HETERO_PREWARM_MAX_LIFETIME_MS - DEADLINE_MARGIN_MS,
    );
    spare.timer = setTimeout(
      () => this.drop(spare, 'expired'),
      Math.max(0, spare.claimableUntil - now),
    );
    spare.timer.unref?.();
  }

  private drop(spare: Spare, reason: string) {
    this.forget(spare.child);
    this.log(`prewarm spare (pid=${spare.child.pid}) dropped: ${reason}`);
    spare.child.stdin?.end();
    setTimeout(() => killGroup(spare.child, { leaderOnlyIfAlive: true }), DROP_GRACE_MS).unref?.();
  }

  private forget(child: ChildProcess) {
    const spare = this.spares.get(child);
    if (!spare) return;
    clearTimeout(spare.timer);
    this.spares.delete(child);
  }

  private waitForReady(child: ChildProcess): Promise<boolean> {
    return new Promise((resolve) => {
      let buffered = '';
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        child.stdout?.off('data', onData);
        child.off('exit', onExit);
        resolve(ok);
      };
      const onData = (chunk: Buffer) => {
        buffered += chunk.toString('utf8');
        const lines = buffered.split('\n');
        buffered = lines.pop() ?? '';
        if (lines.some((line) => line.trim() === HETERO_PREWARM_CLAIM_READY_LINE)) finish(true);
      };
      const onExit = () => finish(false);
      const timer = setTimeout(() => finish(false), this.claimTimeoutMs);
      child.stdout?.on('data', onData);
      child.once('exit', onExit);
    });
  }

  private write(child: ChildProcess, message: HeteroPrewarmStdinMessage) {
    try {
      child.stdin?.write(`${JSON.stringify(message)}\n`);
    } catch {
      // A closed stdin means the spare is exiting; its exit forgets it.
    }
  }
}

/** Signal a detached wrapper's whole group (it holds Claude Code), then the wrapper itself. */
const killGroup = (child: ChildProcess, { leaderOnlyIfAlive = false } = {}) => {
  if (child.pid !== undefined && process.platform !== 'win32') {
    try {
      // The group outlives its leader while any member is left.
      process.kill(-child.pid, 'SIGTERM');
      return;
    } catch {
      // No such group (all gone) or not a group leader: fall through to the wrapper alone.
    }
  }
  if (leaderOnlyIfAlive && (child.exitCode !== null || child.signalCode !== null)) return;
  child.kill('SIGTERM');
};
