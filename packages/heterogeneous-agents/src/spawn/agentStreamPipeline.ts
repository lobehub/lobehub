import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

import { CodexFileChangeTracker } from '../adapters/codex/fileChangeTracker';
import { createCodexImageOutputReader } from '../adapters/codex/imageOutputs';
import { createAdapter } from '../adapters/registry';
import type {
  AgentEventAdapter,
  HeterogeneousAgentEvent,
  PostRunUsageOptions,
  UsageData,
} from '../types';
import { JsonlStreamProcessor } from './jsonlProcessor';
import { readPostRunUsage } from './postRunUsage';
import { toStreamEvent } from './streamEvent';
import { type UploadHeterogeneousImage, uploadToolResultImages } from './toolResultImages';

export type { UploadHeterogeneousImage } from './toolResultImages';

export interface AgentStreamPipelineOptions {
  /** Adapter to use instead of the registered one for `agentType`. */
  adapter?: AgentEventAdapter;
  /** Agent type key (e.g. `claude-code`, `codex`). */
  agentType: string;
  /** Working directory used to resolve relative file paths emitted by CLI tools. */
  cwd?: string;
  /** Environment of the spawned CLI, including its CODEX_HOME. */
  env?: Record<string, string | undefined>;
  /** Last known Codex cumulative usage before a resumed turn starts. */
  initialCumulativeUsage?: UsageData | undefined;
  /** Host-known model to emit before the CLI's first stdout payload. */
  initialModel?: string | undefined;
  /** Claude Code session's cumulative cost before a resumed run starts. */
  initialSessionCostUsd?: number | undefined;
  /** Operation id to stamp onto every emitted `AgentStreamEvent`. */
  operationId: string;
  /** Invocation start, recorded before spawning the CLI. */
  startedAt?: number;
  /**
   * Uploader for tool_result images. When omitted, `pluginState.images` base64
   * entries are dropped (the `[Image: …]` content placeholder is the fallback)
   * so heavy base64 never reaches persistence.
   */
  uploadImage?: UploadHeterogeneousImage;
}

/**
 * Producer-side pipeline that converts CLI stdout chunks into
 * `AgentStreamEvent` batches. Composes the building blocks the
 * heterogeneous-agent contract requires:
 *
 *   stdout chunk → JsonlStreamProcessor → (codex tracker, if applicable) → adapter → toStreamEvent
 *
 * Both the desktop main process and the future `lh hetero exec` CLI feed
 * stdout into this pipeline so consumers (renderer / server) only ever see a
 * single, unified wire shape. Codex's file-change diff/stat enrichment is
 * baked in here so consumers don't need to know it exists.
 */
export class AgentStreamPipeline {
  private readonly processor = new JsonlStreamProcessor();
  private readonly adapter: AgentEventAdapter;
  private readonly agentType: string;
  private readonly operationId: string;
  private readonly codexTracker?: CodexFileChangeTracker;
  private readonly uploadImage?: UploadHeterogeneousImage;
  private readonly readCodexImages: ReturnType<typeof createCodexImageOutputReader>;
  private recoveredCodexImageCallIds = new Set<string>();
  private queuedEvents: AgentStreamEvent[] = [];

  constructor(options: AgentStreamPipelineOptions) {
    this.adapter = options.adapter ?? createAdapter(options.agentType);
    this.agentType = options.agentType;
    this.readCodexImages = createCodexImageOutputReader({
      env: options.env ?? process.env,
      startedAt: options.startedAt ?? Date.now(),
    });
    this.operationId = options.operationId;
    this.uploadImage = options.uploadImage;
    this.codexTracker =
      options.agentType === 'codex' ? new CodexFileChangeTracker(options.cwd) : undefined;

    if (
      options.initialModel ||
      options.initialCumulativeUsage ||
      options.initialSessionCostUsd !== undefined
    ) {
      this.queuedEvents.push(
        ...this.configureSession({
          initialCumulativeUsage: options.initialCumulativeUsage,
          initialSessionCostUsd: options.initialSessionCostUsd,
          model: options.initialModel,
        }),
      );
    }
  }

  /** CC/Codex session id extracted by the underlying adapter (`adapter.sessionId`). */
  get sessionId(): string | undefined {
    return this.adapter.sessionId;
  }

  /**
   * Push a stdout chunk through the pipeline. Resolves with the resulting
   * `AgentStreamEvent` batch in arrival order. Async because the codex
   * tracker reads pre-edit file snapshots from disk for diffs and line stats.
   */
  async push(chunk: Buffer | string): Promise<AgentStreamEvent[]> {
    return this.processPayloads(this.processor.push(chunk));
  }

  /**
   * Drain any trailing buffered line + flush adapter-buffered events. Call
   * when the upstream stdout stream emits `end`.
   */
  async flush(): Promise<AgentStreamEvent[]> {
    const trailing = await this.processPayloads(this.processor.flush());
    const recovered = await this.recoverCodexImages();
    const flushedEvents = [...recovered, ...this.adapter.flush()];
    await uploadToolResultImages(flushedEvents, this.uploadImage);
    const flushed = flushedEvents.map((event) => toStreamEvent(event, this.operationId));
    return [...trailing, ...flushed];
  }

  configureSession(data: {
    initialCumulativeUsage?: UsageData | undefined;
    initialSessionCostUsd?: number | undefined;
    model?: string | undefined;
  }): AgentStreamEvent[] {
    return this.toStreamEvents(
      this.adapter.adapt({
        ...data,
        type: 'session_configured',
      }),
    );
  }

  completeRuntime(data: Record<string, any> = {}): AgentStreamEvent[] {
    return this.toStreamEvents([
      {
        data,
        stepIndex: 0,
        timestamp: Date.now(),
        type: 'agent_runtime_end',
      },
    ]);
  }

  /**
   * Read usage the CLI only wrote to disk (Kimi Code's session wire log) and
   * let the adapter turn it into events. Call after {@link flush} and process
   * exit. Always best-effort: agents without post-run usage, a missing log, or
   * a failing read yield `[]`.
   */
  async collectPostRunUsage(options?: PostRunUsageOptions): Promise<AgentStreamEvent[]> {
    if (!this.adapter.buildPostRunUsageEvents) return [];
    try {
      const usage = await readPostRunUsage(this.agentType, this.adapter.sessionId, options);
      if (!usage) return [];
      return this.toStreamEvents(this.adapter.buildPostRunUsageEvents(usage));
    } catch {
      return [];
    }
  }

  /**
   * Validate provider-specific terminal contracts after a successful process
   * exit. Call only after {@link flush} has drained the full stdout stream.
   */
  validateCompletion(): AgentStreamEvent[] {
    return this.toStreamEvents(this.adapter.validateCompletion?.() ?? []);
  }

  resolveExitCode(code: number | null): number | null {
    return this.adapter.resolveExitCode?.(code) ?? code;
  }

  private async processPayloads(payloads: unknown[]): Promise<AgentStreamEvent[]> {
    const out: AgentStreamEvent[] = this.drainQueuedEvents();

    for (const raw of payloads) {
      const payload = this.codexTracker ? await this.codexTracker.track(raw as any) : raw;
      const rawEvent = payload as { item?: { type?: string }; type?: string };
      const recoverImages =
        rawEvent?.type === 'turn.completed' ||
        rawEvent?.type === 'turn.failed' ||
        (rawEvent?.type === 'item.completed' && rawEvent.item?.type === 'agent_message');
      const recovered = recoverImages ? await this.recoverCodexImages() : [];
      const events = [...recovered, ...this.adapter.adapt(payload)];
      await uploadToolResultImages(events, this.uploadImage);
      out.push(...this.toStreamEvents(events));
    }

    return out;
  }

  private async recoverCodexImages(): Promise<HeterogeneousAgentEvent[]> {
    if (this.agentType !== 'codex' || !this.adapter.sessionId) return [];
    try {
      const items = await this.readCodexImages(this.adapter.sessionId);
      return items.flatMap((item) => {
        if (this.recoveredCodexImageCallIds.has(item.id)) return [];
        this.recoveredCodexImageCallIds.add(item.id);
        return this.adapter.adapt({ item, type: 'item.completed' });
      });
    } catch (error) {
      console.error('Failed to recover Codex tool images from the session transcript:', error);
      return [];
    }
  }

  private drainQueuedEvents(): AgentStreamEvent[] {
    const events = this.queuedEvents;
    this.queuedEvents = [];
    return events;
  }

  private toStreamEvents(events: HeterogeneousAgentEvent[]): AgentStreamEvent[] {
    return events.map((event) => toStreamEvent(event, this.operationId));
  }
}
