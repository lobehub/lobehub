import { createHash } from 'node:crypto';

import { create } from '@bufbuild/protobuf';
import {
  type ChatStreamPayload,
  type ModelRuntimeDiagnostics,
  refineErrorCode,
} from '@lobechat/model-runtime';
import { AgentRuntimeErrorType, type ModelUsage } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';

import {
  type ProjectionCursor,
  RequestEvidenceSchema,
} from '@/server/modules/AgentLoop/proto/plan_pb';
import { classifyLLMError } from '@/server/modules/AgentRuntime/llmErrorClassification';
import { hostEncode } from '@/server/utils/loopHostObservation';

import type { NativePolicy } from './modelNative';
import { providerOverflow } from './modelOverflow';
import type { PrefixComparison } from './modelPrefix';
import { rejectedSampling } from './modelSampling';

export class UnsupportedFeature extends Error {}

type EmptyReply = {
  calls: boolean;
  finishReason?: string;
  images: boolean;
  reasoning: boolean;
};

type Failure = {
  disposition: string;
  errorClass: string;
  overflow?: ReturnType<typeof providerOverflow>;
  retry?: boolean;
};

export interface AttemptBoundary {
  base?: ProjectionCursor;
  called: boolean;
  comparison?: PrefixComparison;
  diagnostics: ModelRuntimeDiagnostics;
  digest: string;
  native?: NativePolicy;
  output: boolean;
  payload?: ChatStreamPayload;
  prefix?: { count: number; digest: string; projectionDigest?: string };
  protocol?: string;
  route?: string;
  startedAt?: number;
  trace: boolean;
}

/** A provider callback can fire after text, reasoning, a tool proposal or usage.
 * Such a request cannot be classified as safely rejected, even after a 4xx. */
export function classifyFailure(boundary: AttemptBoundary, error: unknown): Failure {
  boundary.native?.observe(boundary.diagnostics);
  if (boundary.native?.failure) return boundary.native.failure;
  const response = boundary.diagnostics.providerResponse;
  const value = isRecord(error) ? error : {};
  const detail = isRecord(value.error) ? value.error : {};
  const status = [
    response?.status,
    value.status,
    value.statusCode,
    value.httpStatus,
    detail.status,
  ].find((v): v is number => typeof v === 'number');
  const code = [response?.error?.code, value.errorType, value.code, value.type, detail.code].find(
    (v): v is string => typeof v === 'string',
  );
  const message = [
    value.message,
    detail.message,
    response?.error?.message,
    typeof error === 'string' ? error : undefined,
  ].find((v): v is string => typeof v === 'string');
  const refined =
    refineErrorCode({
      errorType: code ?? AgentRuntimeErrorType.ProviderBizError,
      message,
      httpStatus: status,
    }) ?? code;
  // A transport status or a named limit is stronger evidence than a generic
  // sentence in a provider's error page. Only prompt overflow may shrink a
  // complete history. In particular, a 429 often quotes model token limits.
  let errorClass = 'provider_error';
  const detailText = message ?? '';
  // The worker repeats an unchanged request exactly when the legacy runtime
  // does. A quota that is used up answers 429 as well, and never recovers.
  const retry = classifyLLMError(error).kind === 'retry';
  if (status === 401 || status === 403 || status === 404) errorClass = 'provider_error';
  else if (status === 429 || code === 'rate_limit_exceeded')
    errorClass = retry ? 'rate_limited' : 'provider_error';
  else if (
    status === 413 ||
    code === 'request_too_large' ||
    refined === AgentRuntimeErrorType.RequestBodyTooLarge ||
    /(?:exceeds?|limit|maximum|too (?:large|long))[^\n]{0,64}\b\d+(?:\.\d+)?\s*(?:[kmg]i?b|bytes?)\b/i.test(
      detailText,
    )
  )
    errorClass = 'request_too_large';
  else if (
    code === 'too_many_images' ||
    /(?:too many (?:images?|videos?|audio|media)|(?:maximum|at most)\s+(?:of\s+)?\d+\s+(?:images?|videos?|media)|(?:image|video|audio) count (?:limit|exceeds?))/i.test(
      detailText,
    )
  )
    errorClass = 'media_limit';
  else if (
    code === 'max_output_tokens_exceeded' ||
    /(?:max_(?:output_|completion_)?tokens|output token(?:s| limit)?)\s+(?:is too (?:high|large)|must be|exceeds?|cannot exceed)/i.test(
      detailText,
    )
  )
    errorClass = 'output_limit';
  else if (
    (status === 400 || status === 422) &&
    (code === 'unsupported_parameter' ||
      code === 'unsupported_value' ||
      /unsupported (?:parameter|value)/i.test(detailText))
  ) {
    const nested = isRecord(detail.error) ? detail.error : {};
    const parameter = value.param ?? detail.param ?? nested.param;
    errorClass =
      rejectedSampling(boundary.payload, parameter, detailText) ??
      (parameter === 'tools' ||
      parameter === 'tool_choice' ||
      /unsupported parameter\s*:\s*['"]?(?:tools|tool_choice)\b/i.test(detailText)
        ? 'unsupported_feature'
        : 'unsupported_parameter');
  } else if (
    error instanceof UnsupportedFeature ||
    code === 'unsupported_feature' ||
    /(?:unsupported feature|does not support (?:tools?|images?|video|audio|reasoning|function call))/i.test(
      message ?? '',
    )
  )
    errorClass = 'unsupported_feature';
  else if (
    code === 'context_length_exceeded' ||
    refined === AgentRuntimeErrorType.ExceededContextWindow
  )
    errorClass = 'context_length_exceeded';
  else if (refined === AgentRuntimeErrorType.RateLimitExceeded) errorClass = 'rate_limited';
  const rejected =
    !boundary.output &&
    !response?.usage &&
    !response?.eventCount &&
    status !== undefined &&
    [400, 401, 403, 404, 413, 422, 429].includes(status);
  if (rejected && boundary.called && (status === 400 || status === 422)) {
    const nested = isRecord(detail.error) ? detail.error : {};
    const fields = [code, detailText, value.param, detail.param, nested.param, nested.message]
      .filter((value) => typeof value === 'string')
      .join(' ');
    if (boundary.native?.rejectChanges(fields)) errorClass = 'unsupported_tool_delta';
  }
  return {
    errorClass,
    disposition: !boundary.called ? 'not_sent' : rejected ? 'rejected' : 'unknown',
    ...(errorClass === 'provider_error' && { retry }),
    ...(errorClass === 'context_length_exceeded' &&
      boundary.called &&
      rejected && { overflow: providerOverflow(detailText) }),
  };
}

// Keep the model-runtime payload projection independent of transport options.
// In particular no provider headers, URLs, attachment bytes or billing facts
// belong in trace storage. Native diagnostics contribute timing and size only.
function sanitize(message: ChatStreamPayload['messages'][number]) {
  return {
    ...message,
    content:
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) =>
            part.type === 'text' ? part : { type: part.type, ref: 'attachment' },
          ),
  };
}

// This cursor only describes the sanitized evidence. A cold adapter receives
// and authorizes the entire provider input even if this projection matches.
// Hash the rendered messages, since the same source can produce a different
// projection after a route change or the removal of an attachment.
function projection(boundary: AttemptBoundary, payload: ChatStreamPayload) {
  const { base, prefix, digest } = boundary;
  const { messages } = payload;
  const hit = prefix?.count && prefix.count <= messages.length ? prefix : undefined;
  let retained = hit?.count ?? 0;
  let prior = hit?.digest;
  let hash =
    hit?.projectionDigest ??
    createHash('sha256')
      .update(JSON.stringify(['loop.evidence.v1', boundary.route, payload.model]))
      .digest('hex');
  const suffix = [];
  for (let i = hit?.projectionDigest ? retained : 0; i < messages.length; i++) {
    const message = sanitize(messages[i]);
    hash = createHash('sha256').update(hash).update(JSON.stringify(message)).digest('hex');
    if (i >= retained) suffix.push(message);
    if (!hit && base?.requestDigest && i + 1 === base.count && hash === base.projectionDigest) {
      prior = base.requestDigest;
      retained = base.count;
      suffix.length = 0;
    }
  }
  return {
    messageBaseDigest: prior,
    retainedMessages: retained,
    projectionCursor:
      digest && messages.length
        ? { count: messages.length, projectionDigest: hash, requestDigest: digest }
        : undefined,
    requestJson: JSON.stringify({ ...payload, messages: suffix }),
    roles: suffix.map((item) => item.role),
  };
}

/** A stream that died on the transport before the model produced or billed
 * anything. The legacy runtime repeats this empty reply and no other. */
export function emptyFailure(
  boundary: AttemptBoundary & { usage?: ModelUsage },
  reply: EmptyReply,
) {
  const dropped =
    reply.finishReason === 'network_error' &&
    !reply.reasoning &&
    !reply.calls &&
    !reply.images &&
    boundary.usage?.cost === undefined &&
    boundary.usage?.totalOutputTokens === undefined;
  return { disposition: 'unknown', errorClass: dropped ? 'network_empty' : 'empty' };
}

export function evidenceFor(boundary: AttemptBoundary, error?: Failure) {
  return hostEncode('adapter.evidence', () => buildEvidence(boundary, error));
}

function buildEvidence(boundary: AttemptBoundary, error?: Failure) {
  const { providerRequest, providerResponse } = boundary.diagnostics;
  const sentAt = providerRequest?.sentAt;
  const payload = boundary.payload;
  const native = providerRequest?.payload;
  // An SDK object is not necessarily the transmitted body. Serializing it
  // again duplicates the entire prompt and reports a misleading byte count.
  const encodedBytes =
    boundary.comparison?.encodedBytes ??
    (typeof native === 'string'
      ? Buffer.byteLength(native)
      : ArrayBuffer.isView(native) || native instanceof ArrayBuffer
        ? native.byteLength
        : undefined);
  const rendered = boundary.trace && payload ? projection(boundary, payload) : undefined;
  return create(RequestEvidenceSchema, {
    digest: boundary.digest,
    disposition: error?.disposition ?? 'sent',
    errorClass: error?.errorClass,
    // The runtime can spend time constructing a request or reject it locally.
    // Only the native transport can report that it actually left the host.
    dispatchedAtMs:
      sentAt !== undefined && Number.isSafeInteger(sentAt) && sentAt > 0 ? BigInt(sentAt) : 0n,
    encodedBytes: BigInt(encodedBytes ?? 0),
    upstreamId: providerResponse?.requestId ?? '',
    protocol: providerRequest?.apiMode ?? boundary.protocol ?? '',
    messageBaseDigest: rendered?.messageBaseDigest,
    retainedMessages: rendered?.retainedMessages,
    projectionCursor: rendered?.projectionCursor,
    requestJson: rendered?.requestJson ?? '',
    mappingJson: JSON.stringify({
      overflow: error?.overflow,
      retry: error?.retry,
      prefix: boundary.trace
        ? boundary.comparison?.report(rendered?.projectionCursor?.projectionDigest)
        : undefined,
      route: boundary.route,
      roles: rendered?.roles,
      retainedRoles: rendered?.retainedMessages || undefined,
      encodedBytesKnown: encodedBytes !== undefined,
      runtimeCalledAtMs: boundary.startedAt,
      native: !!providerRequest,
      nativePolicy: boundary.native?.report,
      status: providerResponse?.status,
    }),
  });
}
