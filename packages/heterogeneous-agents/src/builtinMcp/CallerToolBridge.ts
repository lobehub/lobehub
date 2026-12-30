import { randomUUID } from 'node:crypto';

import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

export const DEFAULT_CALLER_TOOL_TIMEOUT_MS = 30 * 60 * 1000;

export type CallerToolCancelReason = 'cancelled' | 'session_ended' | 'timeout';

export interface CallerToolImage {
  data: string;
  mimeType: string;
}

export interface CallerToolResult {
  cancelled?: boolean;
  cancelReason?: CallerToolCancelReason;
  images?: CallerToolImage[];
  output?: string;
}

export interface CallerToolCall {
  arguments: unknown;
  name: string;
  toolCallId?: string;
}

interface PendingEntry {
  cleanup: () => void;
  resolve: (result: CallerToolResult) => void;
}

export interface CallerToolBridgeOptions {
  emit: (event: AgentStreamEvent) => void;
  getStepIndex?: () => number;
  timeoutMs?: number;
}

export class CallerToolBridge {
  private readonly pending_ = new Map<string, PendingEntry>();
  private readonly timeoutMs: number;
  private closed = false;

  constructor(
    public readonly operationId: string,
    private readonly options: CallerToolBridgeOptions,
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_CALLER_TOOL_TIMEOUT_MS;
  }

  get pendingCount(): number {
    return this.pending_.size;
  }

  pending(
    call: CallerToolCall,
    progress: {
      intervalMs?: number;
      onProgress?: (elapsedMs: number, totalMs: number) => void | Promise<void>;
    } = {},
  ): Promise<CallerToolResult> {
    if (this.closed) return Promise.resolve({ cancelReason: 'session_ended', cancelled: true });

    const toolCallId = call.toolCallId ?? randomUUID();
    if (this.pending_.has(toolCallId)) {
      return Promise.reject(
        new Error(`CallerToolBridge: duplicate toolCallId in flight: ${toolCallId}`),
      );
    }
    const startedAt = Date.now();

    return new Promise<CallerToolResult>((resolve) => {
      const timeoutTimer = setTimeout(
        () => this.settle(toolCallId, { cancelReason: 'timeout', cancelled: true }),
        this.timeoutMs,
      );
      const progressTimer = progress.onProgress
        ? setInterval(() => {
            void Promise.resolve(
              progress.onProgress!(Date.now() - startedAt, this.timeoutMs),
            ).catch(() => {});
          }, progress.intervalMs ?? 30_000)
        : undefined;

      this.pending_.set(toolCallId, {
        cleanup: () => {
          clearTimeout(timeoutTimer);
          if (progressTimer) clearInterval(progressTimer);
        },
        resolve,
      });

      this.emit('caller_tool_request', {
        arguments: JSON.stringify(call.arguments ?? {}),
        name: call.name,
        toolCallId,
      });
    });
  }

  resolve(toolCallId: string, result: CallerToolResult): void {
    const entry = this.pending_.get(toolCallId);
    if (!entry) return;
    this.pending_.delete(toolCallId);
    entry.cleanup();
    entry.resolve(result);
  }

  cancelAll(reason: CallerToolCancelReason = 'session_ended'): void {
    if (this.closed) return;
    for (const toolCallId of this.pending_.keys()) {
      this.settle(toolCallId, { cancelReason: reason, cancelled: true });
    }
    this.closed = true;
  }

  // The server keeps its own pending list for `GET /runs/{id}`; a call the
  // producer gives up on must leave it, or the caller would keep running it.
  private settle(toolCallId: string, result: CallerToolResult) {
    if (!this.pending_.has(toolCallId)) return;
    this.emit('caller_tool_response', {
      cancelReason: result.cancelReason,
      cancelled: true,
      toolCallId,
    });
    this.resolve(toolCallId, result);
  }

  private emit(
    type: 'caller_tool_request' | 'caller_tool_response',
    data: Record<string, unknown>,
  ) {
    this.options.emit({
      data,
      operationId: this.operationId,
      stepIndex: this.options.getStepIndex?.() ?? 0,
      timestamp: Date.now(),
      type,
    });
  }
}

export const formatCallerToolResult = (result: CallerToolResult) => {
  if (result.cancelled) {
    const text =
      result.cancelReason === 'timeout'
        ? 'The caller did not return a result for this tool within 30 minutes.'
        : result.cancelReason === 'session_ended'
          ? 'The run ended before the caller returned a result for this tool.'
          : 'The caller cancelled this tool call.';
    return { content: [{ text, type: 'text' as const }], isError: true };
  }
  return {
    content: [
      { text: result.output ?? '', type: 'text' as const },
      ...(result.images ?? []).map((image) => ({
        data: image.data,
        mimeType: image.mimeType,
        type: 'image' as const,
      })),
    ],
  };
};
