import { create } from '@bufbuild/protobuf';
import {
  type ChatStreamPayload,
  type ModelRuntimeDiagnostics,
  refineErrorCode,
} from '@lobechat/model-runtime';
import { AgentRuntimeErrorType } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';

import { RequestEvidenceSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

export class UnsupportedFeature extends Error {}

export interface AttemptBoundary {
  called: boolean;
  diagnostics: ModelRuntimeDiagnostics;
  digest: string;
  output: boolean;
  payload?: ChatStreamPayload;
  prefix?: { count: number; digest: string };
  protocol?: string;
  route?: string;
  startedAt?: number;
  trace: boolean;
}

/** A provider callback can fire after text, reasoning, a tool proposal or usage.
 * Such a request cannot be classified as safely rejected, even after a 4xx. */
export function classifyFailure(boundary: AttemptBoundary, error: unknown) {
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
  let errorClass = 'provider_error';
  if (
    error instanceof UnsupportedFeature ||
    code === 'unsupported_parameter' ||
    code === 'unsupported_feature' ||
    /(?:unsupported (?:parameter|feature)|does not support (?:tools?|images?|video|audio|reasoning|function call))/i.test(
      message ?? '',
    )
  )
    errorClass = 'unsupported_feature';
  else if (
    code === 'context_length_exceeded' ||
    refined === AgentRuntimeErrorType.ExceededContextWindow
  )
    errorClass = 'context_length_exceeded';
  else if (status === 413) errorClass = 'request_too_large';
  else if (
    status === 429 ||
    code === 'rate_limit_exceeded' ||
    refined === AgentRuntimeErrorType.RateLimitExceeded
  )
    errorClass = 'rate_limited';
  const rejected =
    !boundary.output &&
    !response?.usage &&
    !response?.eventCount &&
    status !== undefined &&
    [400, 401, 403, 404, 413, 422, 429].includes(status);
  return {
    errorClass,
    disposition: !boundary.called ? 'not_sent' : rejected ? 'rejected' : 'unknown',
  };
}

// Keep the model-runtime payload projection independent of transport options.
// In particular no provider headers, URLs, attachment bytes or billing facts
// belong in trace storage. Native diagnostics contribute timing and size only.
function projection(payload: ChatStreamPayload, messages: ChatStreamPayload['messages']) {
  return JSON.stringify({
    ...payload,
    messages: messages.map((message) => ({
      ...message,
      content:
        typeof message.content === 'string'
          ? message.content
          : message.content.map((part) =>
              part.type === 'text' ? part : { type: part.type, ref: 'attachment' },
            ),
    })),
  });
}

export function evidenceFor(
  boundary: AttemptBoundary,
  error?: { disposition: string; errorClass: string },
) {
  const { providerRequest, providerResponse } = boundary.diagnostics;
  const payload = boundary.payload;
  const native = providerRequest?.payload;
  // An SDK object is not necessarily the transmitted body. Serializing it
  // again duplicates the entire prompt and reports a misleading byte count.
  const encodedBytes =
    typeof native === 'string'
      ? Buffer.byteLength(native)
      : ArrayBuffer.isView(native) || native instanceof ArrayBuffer
        ? native.byteLength
        : undefined;
  const prefix =
    boundary.trace &&
    payload &&
    boundary.prefix?.count &&
    boundary.prefix.count <= payload.messages.length
      ? boundary.prefix
      : undefined;
  const messages =
    boundary.trace && payload ? payload.messages.slice(prefix?.count ?? 0) : undefined;
  return create(RequestEvidenceSchema, {
    digest: boundary.digest,
    disposition: error?.disposition ?? 'sent',
    errorClass: error?.errorClass,
    dispatchedAtMs: BigInt(Math.trunc(providerRequest?.sentAt ?? boundary.startedAt ?? 0)),
    encodedBytes: BigInt(encodedBytes ?? 0),
    upstreamId: providerResponse?.requestId ?? '',
    protocol: providerRequest?.apiMode ?? boundary.protocol ?? '',
    messageBaseDigest: prefix?.digest,
    retainedMessages: prefix?.count,
    requestJson: payload && messages ? projection(payload, messages) : '',
    mappingJson: JSON.stringify({
      route: boundary.route,
      roles: messages?.map((item) => item.role),
      retainedRoles: prefix?.count,
      encodedBytesKnown: encodedBytes !== undefined,
      native: !!providerRequest,
      status: providerResponse?.status,
    }),
  });
}
