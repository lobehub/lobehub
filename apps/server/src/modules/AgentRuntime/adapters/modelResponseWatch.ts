import {
  type ChatMethodOptions,
  type ChatStreamPayload,
  disableStreamModels,
  type ModelRuntime,
  type ModelRuntimeDiagnostics,
} from '@lobechat/model-runtime';
import { AgentRuntimeErrorType } from '@lobechat/types';

import { withoutConnectionLimits } from '@/server/modules/ModelRuntime/connectionLimits';

/**
 * Ends a model call whose provider stopped answering, instead of waiting for the
 * step invocation's own deadline.
 *
 * Without it a silent connection breaks after 300s (undici), the SDK sends the
 * request twice more and the run retries on top, so one dead channel used to hold a
 * step for about half an hour. This clock covers the whole call, repeats included,
 * and lifts the 300s: see `chatUnderWatch`.
 *
 * The Go engine has the same rules in `go/internal/agentruntime/modelclient/watch.go`.
 */

export type ModelResponseTimeoutStage =
  /** Nothing arrived since the request was sent. */
  | 'first_chunk'
  /** The stream began and then fell silent. */
  | 'stream_idle'
  /** Events keep coming, but hardly any output is in them. */
  | 'too_slow';

export interface ModelResponseLimits {
  firstChunkMs: number;
  idleMs: number;
  /** When the average output speed is looked at for the first time. */
  slowAfterMs: number;
}

/**
 * Thinking a provider keeps to itself looks like silence, so these stay well above
 * a normal wait. `slowAfterMs` has to stay below the time a step always has left when
 * it starts (`INLINE_STEP_START_DEADLINE_MS`), or the step ends first.
 */
export const DEFAULT_MODEL_RESPONSE_LIMITS: ModelResponseLimits = {
  firstChunkMs: 600_000,
  idleMs: 300_000,
  slowAfterMs: 900_000,
};

/**
 * A long answer is no reason to stop: 128k tokens take over 20 minutes on a healthy
 * channel. One character a second is far below any usable model.
 */
export const MIN_OUTPUT_CHARS_PER_SECOND = 1;

/** How often the speed is looked at again after `slowAfterMs`. */
const SLOW_CHECK_INTERVAL_MS = 60_000;

const readLimit = (name: string, fallback: number) => {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
};

/** The limits of this deployment. 0 turns one off. */
export const getModelResponseLimits = (): ModelResponseLimits => ({
  firstChunkMs: readLimit('MODEL_FIRST_CHUNK_TIMEOUT', DEFAULT_MODEL_RESPONSE_LIMITS.firstChunkMs),
  idleMs: readLimit('MODEL_STREAM_IDLE_TIMEOUT', DEFAULT_MODEL_RESPONSE_LIMITS.idleMs),
  slowAfterMs: readLimit('MODEL_SLOW_RESPONSE_TIMEOUT', DEFAULT_MODEL_RESPONSE_LIMITS.slowAfterMs),
});

const TIMEOUT_MESSAGES: Record<ModelResponseTimeoutStage, string> = {
  first_chunk: 'The model provider did not start to answer in time',
  stream_idle: 'The model provider stopped sending its answer',
  too_slow: 'The model provider answered too slowly to finish',
};

const createProviderResponseTimeoutError = (
  provider: string,
  detail: { elapsedMs: number; stage: ModelResponseTimeoutStage; timeoutMs: number },
) => {
  const message = TIMEOUT_MESSAGES[detail.stage];
  return Object.assign(new Error(message), {
    error: { ...detail, message },
    errorType: AgentRuntimeErrorType.ProviderResponseTimeout,
    provider,
  });
};

export const isProviderResponseTimeoutError = (error: unknown): boolean =>
  (error as { errorType?: unknown } | null)?.errorType ===
  AgentRuntimeErrorType.ProviderResponseTimeout;

/**
 * Whether the provider is asked for one complete document instead of a stream. A
 * runtime can turn streaming off by itself; the request it recorded says so.
 */
export const isDocumentRequest = (
  payload: { model?: unknown; stream?: unknown },
  diagnostics?: ModelRuntimeDiagnostics,
) => {
  if (payload.stream === false || disableStreamModels.has(String(payload.model))) return true;
  const sent = diagnostics?.providerRequest?.payload as { stream?: unknown } | null | undefined;
  return sent?.stream === false;
};

interface WatchModelResponseInput {
  /**
   * Whether the request asks for one complete document. Its first byte is the whole
   * answer, so only `slowAfterMs` applies. Asked late: the runtime decides it while
   * it builds the request.
   */
  isDocument: () => boolean;
  limits?: ModelResponseLimits;
  /** Characters of output so far, `Infinity` once there is an image. */
  outputSize: () => number;
  provider: string;
  /** A stop from elsewhere (the user, the invocation deadline). It keeps its own meaning. */
  stopped?: AbortSignal;
}

export interface ModelResponseWatch {
  /** Stop the clocks; call once the call settles. */
  dispose: () => void;
  /** Set once this watch has stopped the call. */
  readonly error?: ReturnType<typeof createProviderResponseTimeoutError>;
  /** The provider sent something, whatever it was. */
  heard: () => void;
  signal: AbortSignal;
}

export const watchModelResponse = ({
  isDocument,
  limits = getModelResponseLimits(),
  outputSize,
  provider,
  stopped,
}: WatchModelResponseInput): ModelResponseWatch => {
  const startedAt = Date.now();
  const controller = new AbortController();
  let disposed = false;
  let error: ModelResponseWatch['error'];
  let heardAt: number | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let slowness: ReturnType<typeof setTimeout> | undefined;

  const dispose = () => {
    disposed = true;
    clearTimeout(silence);
    clearTimeout(slowness);
  };

  const stop = (stage: ModelResponseTimeoutStage, timeoutMs: number) => {
    dispose();
    if (stopped?.aborted) return;
    error = createProviderResponseTimeoutError(provider, {
      elapsedMs: Date.now() - startedAt,
      stage,
      timeoutMs,
    });
    controller.abort(error);
  };

  /**
   * Waits for the end of a silence. What arrives in the meantime only leaves its time, and
   * the timer goes on with what is left when it fires: a stream can bring very many lines.
   */
  const waitInSilence = (timeoutMs: number, leftMs = timeoutMs) => {
    clearTimeout(silence);
    silence = undefined;
    if (timeoutMs <= 0) return;
    silence = setTimeout(() => {
      silence = undefined;
      if (isDocument()) return;
      const left = heardAt === undefined ? 0 : heardAt + timeoutMs - performance.now();
      if (left > 0) waitInSilence(timeoutMs, Math.ceil(left));
      else stop(heardAt === undefined ? 'first_chunk' : 'stream_idle', timeoutMs);
    }, leftMs);
  };

  const checkSpeed = () => {
    const elapsedMs = Date.now() - startedAt;
    if (outputSize() < (elapsedMs / 1000) * MIN_OUTPUT_CHARS_PER_SECOND) {
      stop('too_slow', limits.slowAfterMs);
      return;
    }
    slowness = setTimeout(checkSpeed, SLOW_CHECK_INTERVAL_MS);
  };

  waitInSilence(limits.firstChunkMs);
  if (limits.slowAfterMs > 0) slowness = setTimeout(checkSpeed, limits.slowAfterMs);

  return {
    dispose,
    get error() {
      return error;
    },
    heard: () => {
      if (disposed) return;
      const first = heardAt === undefined;
      heardAt = performance.now();
      if (first || !silence) waitInSilence(limits.idleMs);
    },
    signal: controller.signal,
  };
};

/** How long one request waits for a response before it is sent again: the default of the SDKs. */
const REQUEST_TIMEOUT_MS = 600_000;

/** `chat` that leaves a silent provider to `watch`, not to the shorter limits of a connection. */
export const chatUnderWatch = (
  runtime: Pick<ModelRuntime, 'chat'>,
  payload: ChatStreamPayload,
  options: ChatMethodOptions,
  watch: ModelResponseWatch | undefined,
) =>
  watch
    ? withoutConnectionLimits(() =>
        runtime.chat(payload, { ...options, requestTimeout: REQUEST_TIMEOUT_MS }),
      )
    : runtime.chat(payload, options);
