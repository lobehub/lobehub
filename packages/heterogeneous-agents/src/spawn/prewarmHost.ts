import type { ChildProcess } from 'node:child_process';

import type {
  HeteroPrewarmIdentity,
  PrewarmHeteroAgentParams,
  PrewarmHeteroAgentResult,
} from '../protocol/prewarm';
import {
  HeteroPrewarmPool,
  type HeteroPrewarmPoolOptions,
  type PrewarmSpareSpec,
} from './prewarmPool';

/** A gateway dispatch of a heterogeneous agent, as far as prewarming cares. */
export interface PrewarmDispatchLaunch {
  agentId?: string;
  agentType: string;
  /** Resolved `lh hetero exec` wrapper args. */
  args?: readonly string[];
  claudeCodeEntrypoint?: string;
  /**
   * The run carries per-run spawn-time overrides a spare cannot take (e.g.
   * requester-allowed credentials, caller tools, Brain-Hand exec target,
   * disabled built-in tools, denied tool permissions, or `runtimePrompt: 'none'`).
   * It starts cold and retires spares of its topic without permanently excluding
   * the agent from future prewarms.
   */
  coldOnly?: boolean;
  cwd?: string;
  permissionMode?: string;
  resumeSessionId?: string;
  /** See `PrewarmSpareSpec.systemPrompt`. */
  systemPrompt?: string;
  topicId: string;
  /** The run uses a credential or account routing instead of the device's own login. */
  usesCredential: boolean;
}

/**
 * How the last dispatch of an agent on this device launched it. The server
 * sends only what it alone knows (resume session, permission mode); the rest
 * of a spare's launch is learned here, so a spare starts exactly as the next
 * dispatch would.
 */
interface LaunchTemplate {
  args: readonly string[];
  claudeCodeEntrypoint?: string;
  cwd: string;
  /** Runs of this agent use a credential or account routing: never prewarmed. */
  excluded: boolean;
  systemPrompt?: string;
}

export interface HeteroPrewarmHostOptions extends Omit<HeteroPrewarmPoolOptions, 'spawnSpare'> {
  /** Working directory of a dispatch that names none. */
  defaultCwd: () => string;
  /** A provider credential installed on this device applies to Claude Code. */
  hasInstalledCredential: () => Promise<boolean>;
  /** A run of `topicId` is in progress on this device. */
  isTopicRunning: (topicId: string) => boolean;
  spawnSpare: HeteroPrewarmPoolOptions['spawnSpare'];
}

const MAX_TEMPLATES = 50;

/**
 * A dispatch of a topic counts as running from its start until the host
 * registers its process (`isTopicRunning`); this covers the gap between. A
 * spare started in it would resume the session as it was before that run.
 */
const DISPATCH_SETTLE_MS = 10_000;
const templateKey = (agentId: string, topicId?: string) => `${agentId}\0${topicId ?? ''}`;
const skipped = (reason: string): PrewarmHeteroAgentResult => ({ reason, status: 'skipped' });

/**
 * One device's Claude Code prewarming: learns each agent's launch from its
 * dispatches, answers the server's `prewarmHeteroAgent` RPC, and hands
 * dispatches to matching spares. Both `lh connect` and the desktop app host
 * one; they differ only in how a spare is spawned.
 */
export class HeteroPrewarmHost {
  private pool?: HeteroPrewarmPool;
  private disposed = false;
  /** When each topic last started a dispatch here. */
  private readonly dispatchedAt = new Map<string, number>();
  private readonly templates = new Map<string, LaunchTemplate>();

  constructor(private readonly options: HeteroPrewarmHostOptions) {}

  /** Learn how this dispatch launches its agent, for the next spare. */
  remember(launch: PrewarmDispatchLaunch): void {
    this.markDispatched(launch.topicId);
    // It never claims, yet moves the session on: a spare of its topic resumed
    // the session before it, and a later run on the device login must not get it.
    if (launch.usesCredential || launch.coldOnly) this.pool?.dropTopic(launch.topicId);
    if (launch.coldOnly && !launch.usesCredential) return;
    if (launch.agentType !== 'claude-code' || !launch.agentId) return;
    const template: LaunchTemplate = {
      args: launch.args ?? [],
      claudeCodeEntrypoint: launch.claudeCodeEntrypoint,
      cwd: launch.cwd ?? this.options.defaultCwd(),
      excluded: launch.usesCredential,
      systemPrompt: launch.systemPrompt,
    };
    for (const key of [templateKey(launch.agentId), templateKey(launch.agentId, launch.topicId)]) {
      this.templates.delete(key);
      this.templates.set(key, template);
    }
    while (this.templates.size > MAX_TEMPLATES)
      this.templates.delete(this.templates.keys().next().value!);
  }

  /** Device RPC `prewarmHeteroAgent`: start (or keep alive) a spare for the next dispatch. */
  async prewarm(params: PrewarmHeteroAgentParams): Promise<PrewarmHeteroAgentResult> {
    if (this.disposed) return skipped('the host is stopping');
    if (params.agentType !== 'claude-code') return skipped('only Claude Code is prewarmed');
    const template =
      (params.topicId && this.templates.get(templateKey(params.agentId, params.topicId))) ||
      this.templates.get(templateKey(params.agentId));
    if (!template) return skipped('no run of this agent on this device yet');
    // A credential's lease is taken at spawn and must cover the agent's whole
    // life; a spare started on the device's own login would bypass it.
    if (template.excluded) return skipped('runs use a credential or account routing');
    if (await this.options.hasInstalledCredential())
      return skipped('an installed credential applies');
    // `dispose` may have run while the lookup above was pending.
    if (this.disposed) return skipped('the host is stopping');
    if (params.topicId && this.isTopicBusy(params.topicId)) return skipped('the topic is running');

    const status = this.getPool().warm(
      {
        args: template.args,
        claudeCodeEntrypoint: template.claudeCodeEntrypoint,
        cwd: template.cwd,
        permissionMode: params.permissionMode,
        resumeSessionId: params.resumeSessionId,
        systemPrompt: template.systemPrompt,
      },
      params.topicId,
    );
    return { status };
  }

  /** A spare could serve this dispatch: worth awaiting `claim` for. */
  canClaim(launch: PrewarmDispatchLaunch): boolean {
    return (
      !!this.pool?.size &&
      launch.agentType === 'claude-code' &&
      !launch.usesCredential &&
      !launch.coldOnly
    );
  }

  /**
   * Hand a dispatch on the device's own login to a matching spare. Resolves
   * the wrapper process once it acknowledged the run, or `undefined` to spawn
   * cold. Either way, spares of the same topic are retired: they resumed the
   * session before this run.
   */
  async claim(
    launch: PrewarmDispatchLaunch,
    run: { identity: HeteroPrewarmIdentity; input: unknown },
  ): Promise<ChildProcess | undefined> {
    if (!this.pool || !this.canClaim(launch)) return;
    const child = await this.pool.claim(this.specOf(launch), run);
    this.pool.dropTopic(launch.topicId);
    return child;
  }

  /** Drop every spare (the host is stopping). */
  dispose(): void {
    this.disposed = true;
    this.pool?.dispose();
  }

  private markDispatched(topicId: string) {
    const now = Date.now();
    for (const [topic, at] of this.dispatchedAt) {
      if (now - at >= DISPATCH_SETTLE_MS) this.dispatchedAt.delete(topic);
    }
    this.dispatchedAt.set(topicId, now);
  }

  private isTopicBusy(topicId: string) {
    const at = this.dispatchedAt.get(topicId);
    return (
      (at !== undefined && Date.now() - at < DISPATCH_SETTLE_MS) ||
      this.options.isTopicRunning(topicId)
    );
  }

  private getPool() {
    this.pool ??= new HeteroPrewarmPool(this.options);
    return this.pool;
  }

  private specOf(launch: PrewarmDispatchLaunch): PrewarmSpareSpec {
    return {
      args: launch.args ?? [],
      claudeCodeEntrypoint: launch.claudeCodeEntrypoint,
      cwd: launch.cwd ?? this.options.defaultCwd(),
      permissionMode: launch.permissionMode,
      resumeSessionId: launch.resumeSessionId,
      systemPrompt: launch.systemPrompt,
    };
  }
}
