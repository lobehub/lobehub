import { AgentRuntimeErrorType, ChatErrorType, type ChatMessageError } from '@lobechat/types';
import { ModelProvider } from 'model-bank';

import { isRecord } from '../utils/object';
import {
  extractOpenRouterRawErrorMessage,
  isGenericOpenRouterErrorMessage,
} from '../utils/openrouterError';
import { refineErrorCode } from './refine';
import { formatErrorRef, getErrorCodeSpec } from './specs';
import { hasExplicitUpstreamQuota } from './upstreamQuota';

/** Pull a usable HTTP status out of the nested upstream error object. */
const extractHttpStatus = (body: unknown): number | undefined => {
  if (!body || typeof body !== 'object') return undefined;
  const b = body as { error?: { status?: unknown }; status?: unknown; statusCode?: unknown };
  if (typeof b.status === 'number') return b.status;
  if (typeof b.statusCode === 'number') return b.statusCode;
  if (b.error && typeof b.error === 'object' && typeof b.error.status === 'number') {
    return b.error.status;
  }
  return undefined;
};

const extractProvider = (body: unknown): string | undefined => {
  if (!body || typeof body !== 'object') return undefined;
  const p = (body as { provider?: unknown }).provider;
  return typeof p === 'string' ? p : undefined;
};

/**
 * Find the first human-readable message in an error value, walking the nested `error`,
 * `_responseBody` and `body` layers that runtime payloads use.
 */
export const extractErrorMessage = (value: unknown, depth = 0): string | undefined => {
  if (typeof value === 'string') return value.trim() ? value : undefined;
  if (!isRecord(value) || depth > 5) return undefined;
  if (typeof value.message === 'string' && value.message.trim() && value.message !== 'error') {
    if (isGenericOpenRouterErrorMessage(value.message)) {
      const rawMessage = extractOpenRouterRawErrorMessage(value);
      if (rawMessage) return rawMessage;
    }
    return value.message;
  }
  const rawMessage = extractOpenRouterRawErrorMessage(value);
  if (rawMessage) return rawMessage;
  for (const nested of [value.error, value._responseBody, value.body]) {
    const message = extractErrorMessage(nested, depth + 1);
    if (message) return message;
  }
};

interface ChatCompletionErrorPayloadLike {
  _responseBody?: unknown;
  body?: unknown;
  budget?: unknown;
  error?: unknown;
  errorType: ChatMessageError['type'];
  message?: string;
  provider?: unknown;
}

const mergePayloadError = (
  sourceBody: Record<string, unknown>,
  payload: ChatCompletionErrorPayloadLike,
): unknown | undefined => {
  if (
    payload.body !== undefined ||
    payload._responseBody === undefined ||
    payload.error === undefined
  )
    return undefined;
  if (!('error' in sourceBody)) return payload.error;
  if (isRecord(sourceBody.error) && isRecord(payload.error)) {
    return { ...payload.error, ...sourceBody.error };
  }
};

const buildPayloadBody = (
  payload: ChatCompletionErrorPayloadLike,
  originalError: unknown,
  message: string,
): unknown => {
  // Runtime payloads often keep UI context (for example quota hints) next to
  // `error`, while `error` itself only carries the display message. Merge both
  // layers so normalizing `{ errorType, error }` does not drop the fields the
  // chat error renderer needs later.
  const sourceBody = payload.body ?? payload._responseBody ?? payload.error ?? originalError;
  /**
   * Error hooks attach display fields such as `traceId` through `_responseBody`. A stream error
   * already carries the provider `body`, which would otherwise hide them from the error card.
   */
  const displayFields =
    payload.body !== undefined &&
    isRecord(payload._responseBody) &&
    payload._responseBody !== payload.body
      ? payload._responseBody
      : undefined;
  const context: Record<string, unknown> = {};

  if (payload.budget !== undefined) context.budget = payload.budget;
  if (typeof payload.provider === 'string') context.provider = payload.provider;

  if (isRecord(sourceBody)) {
    const payloadError = mergePayloadError(sourceBody, payload);

    return {
      ...sourceBody,
      ...displayFields,
      // `_responseBody` is the display-facing body, but gateway/model-runtime
      // still carries status/provider details in `error` for some failures:
      // `{ _responseBody: { error: { message } }, error: { status: 402 } }`.
      ...(payloadError === undefined ? {} : { error: payloadError }),
      ...(payload.budget !== undefined && !('budget' in sourceBody)
        ? { budget: payload.budget }
        : {}),
      ...(typeof payload.provider === 'string' && !('provider' in sourceBody)
        ? { provider: payload.provider }
        : {}),
      ...('message' in sourceBody ? {} : { message }),
    };
  }

  return {
    ...context,
    ...(sourceBody === undefined ? {} : { error: sourceBody }),
    message,
  };
};

/**
 * Cap a stack before it lands in `agent_operations.error` / trace snapshots.
 * The top frames identify the throw site; the rest is runtime plumbing that
 * would only bloat every stored error row.
 */
const STACK_MAX_CHARS = 1000;
const CAUSE_MAX_CHARS = 300;

const truncateStack = (stack: string | undefined): string | undefined => {
  if (!stack) return undefined;
  return stack.length > STACK_MAX_CHARS ? `${stack.slice(0, STACK_MAX_CHARS)}…` : stack;
};

/**
 * Merge classification metadata from `ERROR_CODE_SPECS` onto a normalized
 * `ChatMessageError`. Codes that aren't in the spec table (fallbacks like
 * `InternalServerError`, or numeric ChatErrorType values) pass through
 * unchanged — every classification field stays optional.
 *
 * Keeping enrichment in one place means downstream consumers (`agent_operations.error`
 * JSONB, S3 trace snapshots, agent-gateway WS push, dashboards) all get the
 * same shape without re-running pattern matching themselves.
 */
/** The model gate's messages for a model the user's plan does not include. */
export const PLAN_GATE_PATTERN =
  /available on paid plans only|is not included in this plan|needs a Plus, Pro or Max subscription|requires Auto or a top-up package|require a Max plan or a paid Workspace plan/i;

/** `body.reason` of a usage-security refusal the user clears by finishing onboarding. */
const NOT_ONBOARDED_REASON = 'not_onboarded';

const forbiddenCodeOf = ({ body, message }: ChatMessageError) => {
  const { reason, tier } = isRecord(body) ? body : {};
  if (typeof reason === 'string' && reason)
    return reason === NOT_ONBOARDED_REASON
      ? ChatErrorType.OnboardingRequired
      : ChatErrorType.UsageSecurityBlocked;
  if ((typeof tier === 'string' && tier) || PLAN_GATE_PATTERN.test(message ?? ''))
    return ChatErrorType.PlanModelNotIncluded;
};

/**
 * Classification for a platform admission refusal that arrives as a bare HTTP 403.
 *
 * The model gateway rejects a call it will not serve before any provider sees it, either
 * because the user's plan does not include the model (`body.tier`) or because a usage-security
 * gate holds the account (`body.reason`). Both carry the numeric `Forbidden` type, which has no
 * spec, so the dedicated code is put next to it, in `code` and `errorRef`. The `type` stays as
 * is: shipped clients pick the upgrade and onboarding cards from it.
 *
 * A bare `Forbidden` with neither marker is left unclassified on purpose: the refusal lost
 * its explanation somewhere upstream, which is a defect to fix rather than a user state.
 */
const classifyForbidden = (formatted: ChatMessageError): ChatMessageError | undefined => {
  if (String(formatted.type) !== String(ChatErrorType.Forbidden)) return undefined;
  const spec = getErrorCodeSpec(forbiddenCodeOf(formatted));
  if (!spec) return undefined;

  return {
    ...formatted,
    attribution: spec.attribution,
    category: spec.category,
    code: spec.code,
    countAsFailure: spec.countAsFailure,
    errorRef: formatErrorRef(spec.code),
    httpStatus: spec.httpStatus,
    isFallback: spec.isFallback ?? false,
    numericId: spec.numericId,
    retryable: spec.retryable,
    severity: spec.severity,
  };
};

export interface NormalizeChatMessageErrorOptions {
  /**
   * The provider the run was configured with. A router reaches other upstreams on its behalf, and
   * some adapters name that upstream (`azure`, `google`, …) in the error instead.
   */
  configuredProvider?: string;
}

const extractConfiguredProvider = (body: unknown): string | undefined =>
  isRecord(body) && typeof body.configuredProvider === 'string'
    ? body.configuredProvider
    : undefined;

/** The limits an upstream account can run into, whoever owns that account. */
const ACCOUNT_LIMIT_CODES = new Set<string>([
  AgentRuntimeErrorType.InsufficientQuota,
  AgentRuntimeErrorType.RateLimitExceeded,
]);

/**
 * On the platform's own provider the exhausted upstream account belongs to LobeHub, so the user
 * cannot fix it: file it with the provider like any other failure of that channel. The adapters
 * assign the type from the upstream reply without knowing whose key it was. A user's own LobeHub
 * allowance has separate codes (`FreePlanLimit`, `SubscriptionPlanLimit`, …) and stays on the user.
 *
 * An error that names the upstream keeps the configured provider on its body, so a later pass
 * without the option (message write, client) reaches the same answer.
 */
const platformLimitFields = (
  code: string,
  body: unknown,
  configuredProvider: string | undefined,
): Partial<ChatMessageError> | undefined => {
  const provider = extractProvider(body);
  if ((configuredProvider ?? provider) !== ModelProvider.LobeHub || !ACCOUNT_LIMIT_CODES.has(code))
    return undefined;

  return {
    ...(provider !== ModelProvider.LobeHub && {
      body: { ...(isRecord(body) ? body : {}), configuredProvider },
    }),
    ...(code === AgentRuntimeErrorType.InsufficientQuota && {
      attribution: 'provider',
      countAsFailure: true,
      severity: 'error',
    }),
  };
};

/**
 * The driver or socket error behind a wrapper such as `Failed query: …` or `fetch failed`. The
 * wrapper's own message does not say why it failed.
 */
const readErrorCause = (error: Error) => {
  const { cause } = error;
  if (!isRecord(cause) && !(cause instanceof Error)) return undefined;
  const { code, message, name } = cause as { code?: unknown; message?: unknown; name?: unknown };
  const fields = {
    ...((typeof code === 'string' || typeof code === 'number') && { code }),
    ...(typeof message === 'string' && message && { message: message.slice(0, CAUSE_MAX_CHARS) }),
    ...(typeof name === 'string' && name && { name }),
  };
  return fields.code !== undefined || fields.message ? fields : undefined;
};

const enrichWithSpec = (
  formatted: ChatMessageError,
  options?: NormalizeChatMessageErrorOptions,
): ChatMessageError => {
  // Generic `ProviderBizError` is re-derived from the message / HTTP status into
  // a more specific code before enrichment, so the catch-all doesn't swallow
  // rate-limits, network drops, quota, etc. Specific codes pass through.
  const configuredProvider =
    options?.configuredProvider ?? extractConfiguredProvider(formatted.body);
  const refined = refineErrorCode({
    configuredProvider,
    errorType: String(formatted.type),
    httpStatus: extractHttpStatus(formatted.body),
    message: formatted.message,
    provider: extractProvider(formatted.body),
  });
  const type = hasExplicitUpstreamQuota(formatted)
    ? AgentRuntimeErrorType.InsufficientQuota
    : (refined ?? formatted.type);

  // `getErrorCodeSpec` is keyed by `ILobeAgentRuntimeErrorType` strings; coerce
  // because `ChatMessageError['type']` widens to include numeric `ChatErrorType`
  // values, which simply miss the lookup and pass through unenriched.
  const spec = getErrorCodeSpec(String(type));
  if (!spec) return classifyForbidden(formatted) ?? formatted;

  // A reference stamped for the type this error no longer has would name another failure.
  const { errorRef, ...rest } = formatted;

  return {
    ...rest,
    ...(errorRef && type === formatted.type ? { errorRef } : {}),
    attribution: spec.attribution,
    category: spec.category,
    countAsFailure: spec.countAsFailure,
    httpStatus: spec.httpStatus,
    isFallback: spec.isFallback ?? false,
    numericId: spec.numericId,
    retryable: spec.retryable,
    severity: spec.severity,
    ...platformLimitFields(spec.code, formatted.body, configuredProvider),
    type,
  };
};

/**
 * Normalize an arbitrary thrown value into `ChatMessageError`, then attach
 * classification metadata from `ERROR_CODE_SPECS` so the resulting object
 * is self-describing for everything downstream of the runtime catch block.
 *
 * Handles four input shapes:
 *
 * 1. `ChatCompletionErrorPayload` — what `model-runtime` throws on LLM
 *    failures: `{ errorType, error, provider?, message? }`.
 * 2. Already-normalized `ChatMessageError` (`{ type, message?, body? }`)
 *    — re-enriched in place so the helper is safe to call twice (the inner
 *    `runtime.step()` non-throwing error path and the outer `executeStep`
 *    catch can both run through here without double-wrapping).
 * 3. Standard `Error` instance — wrapped as `InternalServerError`.
 * 4. Anything else — a loosely-typed `{ message }` body (e.g. a heterogeneous CLI
 *    agent's wire `error` event data `{ code, message, stderr }`) or a raw string —
 *    mapped to `AgentRuntimeError` with a real extracted message. This branch is
 *    the single canonical replacement for the hetero-specific `toChatMessageError`.
 */
export const normalizeChatMessageError = (
  error: unknown,
  options?: NormalizeChatMessageErrorOptions,
): ChatMessageError => {
  if (
    isRecord(error) &&
    (typeof error.errorType === 'string' || typeof error.errorType === 'number')
  ) {
    const payload: ChatCompletionErrorPayloadLike = {
      ...error,
      errorType: error.errorType as ChatMessageError['type'],
      message: typeof error.message === 'string' ? error.message : undefined,
    };
    const payloadMessage =
      payload.message && payload.message !== 'error' ? payload.message : undefined;
    const message =
      (payloadMessage && !isGenericOpenRouterErrorMessage(payloadMessage)
        ? payloadMessage
        : undefined) ??
      extractErrorMessage(payload.body) ??
      extractErrorMessage(payload._responseBody) ??
      extractErrorMessage(payload.error) ??
      payloadMessage ??
      String(payload.errorType);

    return enrichWithSpec(
      {
        body: buildPayloadBody(payload, error, message),
        message,
        type: payload.errorType,
      },
      options,
    );
  }

  // Path 2: already-normalized ChatMessageError shape — has `type` but not
  // `errorType`, and isn't a thrown Error instance. Common when the inner
  // runtime.step() catch has already stuffed a partial ChatMessageError into
  // `newState.error` and the outer service is just topping it up.
  if (
    error &&
    typeof error === 'object' &&
    !(error instanceof Error) &&
    'type' in error &&
    (typeof (error as { type: unknown }).type === 'string' ||
      typeof (error as { type: unknown }).type === 'number')
  ) {
    const { _responseBody: responseBody, ...formatted } = error as ChatMessageError & {
      _responseBody?: unknown;
    };
    const message = extractErrorMessage(formatted);
    // Error hooks attach display fields such as `traceId` through `_responseBody`, including on
    // a typed provider stream error that fails a router's last channel mid-stream.
    const body =
      isRecord(responseBody) && responseBody !== formatted.body
        ? { ...(isRecord(formatted.body) ? formatted.body : {}), ...responseBody }
        : formatted.body;
    return enrichWithSpec(
      {
        ...formatted,
        ...(body === undefined ? {} : { body }),
        ...(message ? { message } : {}),
      },
      options,
    );
  }

  if (error instanceof Error) {
    // Unclassified harness throw: nothing upstream recognized it, so `name` +
    // `message` are all the triage signal there is — and for a `SyntaxError`
    // out of some `JSON.parse` those two say nothing about WHERE it blew up.
    // Persist a bounded stack so a recurring 500 is locatable from the stored
    // operation instead of needing a live repro.
    // Error hooks attach display fields such as `traceId` through `_responseBody` — also on
    // plain Errors, e.g. a provider stream that fails with `TypeError: terminated`.
    const responseBody = (error as { _responseBody?: unknown })._responseBody;
    const cause = readErrorCause(error);
    return enrichWithSpec(
      {
        body: {
          ...(isRecord(responseBody) ? responseBody : {}),
          ...(cause && { cause }),
          name: error.name,
          stack: truncateStack(error.stack),
        },
        message: error.message,
        type: ChatErrorType.InternalServerError,
      },
      options,
    );
  }

  // Path 4: arbitrary thrown value. A loosely-typed object (no `errorType`, no
  // string/number `type`) keeps its body and contributes its `.message` rather
  // than being stringified to '[object Object]' — this is what the heterogeneous
  // CLI agents emit on the wire (`{ code, message, stderr }`). A raw string or any
  // other primitive becomes a `{ message }` body. Mirrors the former
  // `toChatMessageError`, then runs through `enrichWithSpec` so even these get
  // classification (the bare hetero formatter never did).
  if (isRecord(error)) {
    return enrichWithSpec(
      {
        body: error,
        message: extractErrorMessage(error) ?? 'Agent runtime error',
        type:
          typeof error.code === 'string'
            ? (getErrorCodeSpec(error.code)?.code ?? AgentRuntimeErrorType.AgentRuntimeError)
            : AgentRuntimeErrorType.AgentRuntimeError,
      },
      options,
    );
  }

  const message = typeof error === 'string' ? error : 'Agent runtime error';
  return enrichWithSpec(
    {
      body: { message },
      message,
      type: AgentRuntimeErrorType.AgentRuntimeError,
    },
    options,
  );
};
