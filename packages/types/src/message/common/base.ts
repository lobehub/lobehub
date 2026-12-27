import { z } from 'zod';

import type { ILobeAgentRuntimeErrorType } from '../../agentRuntime';
import type { ErrorType } from '../../fetch';
import type { IToolErrorType } from '../../tool/error';

/**
 * Orthogonal to `type`: `type` says *what* the error is, the four fields below
 * say *how to react to it*. Sourced from `ERROR_CODE_SPECS` in `model-runtime`
 * at the point where a thrown error is normalized into `ChatMessageError`, so
 * downstream consumers (DB JSONB, S3 snapshot, gateway WS push, dashboards)
 * don't have to redo the classification themselves.
 *
 * All fields are optional — codes not registered in `ERROR_CODE_SPECS` (or
 * fallback shapes like `InternalServerError`) will not carry them.
 */
export type ChatMessageErrorAttribution = 'user' | 'provider' | 'harness' | 'system';
export type ChatMessageErrorSeverity = 'info' | 'warning' | 'error' | 'critical';

/**
 * Structured allowance context attached by a cost-admission gate when a run is
 * rejected for want of spendable credits. It rides along inside
 * `ChatMessageError['body'].budget`, so consumers can tell the user *which*
 * allowance ran out and by how much instead of a single generic "not enough
 * credits" line.
 *
 * `budgetTypeAtError` is an opaque tag naming the allowance that was checked —
 * whoever mounts the gate defines its vocabulary, and renderers that don't
 * recognize a tag must fall back to generic copy rather than guessing.
 *
 * Every field is optional: an admission gate that can't price the request
 * upfront still reports the failure, just without the numbers.
 */
export interface ChatErrorBudgetContext {
  /** Credits still spendable on the exhausted allowance. */
  availableCredits?: number;
  /** Opaque tag naming which allowance was checked. */
  budgetTypeAtError?: string;
  /** Credits the rejected request was estimated to need. */
  requiredCredits?: number;
  /** `requiredCredits - availableCredits`, floored at 0. */
  shortfallCredits?: number;
}

/**
 * Safe context for a run that failed before its agent started (fail-fast
 * dispatch), for completion hooks and IM replies. Only allowlisted fields:
 * the free-form dispatch detail stays on the message row.
 */
export interface ChatErrorDispatchContext {
  agentType: string;
  /** The sender may not use the agent's device, so the run fell back to the cloud sandbox. */
  deviceAccessDenied?: boolean;
  /** Machine code the sandbox service refused the spawn with, e.g. `ECONNRESET`. Never its text. */
  errorCode?: string;
  /** HTTP status of the refused spawn request. */
  httpStatus?: number;
  /** Environment-variable name of a credential the sandbox reported missing — never its value. */
  missingCredential?: string;
  stage: 'sandbox_spawn';
}

/** Safe external-agent error context for completion hooks and IM replies. */
export interface ChatErrorHeterogeneousContext {
  agentType: string;
  kind: string;
  rateLimitType?: string;
  /** Quota reset as Unix epoch seconds, only from a rejected quota window. */
  resetsAt?: number;
}

/**
 * Chat message error object
 */
export interface ChatMessageError {
  /** Who owns the fix — surfaces user-vs-harness split on dashboards. */
  attribution?: ChatMessageErrorAttribution;
  body?: any;
  /** Semantic bucket for slicing (auth / quota / capacity / …). */
  category?: string;
  /**
   * Finer code behind `type`: the raw device-gateway code of a failed dispatch, or the dedicated
   * code of a refusal whose `type` stays the numeric 403 that shipped clients pick a card from.
   */
  code?: string;
  /** Whether this counts toward operational failure metrics. */
  countAsFailure?: boolean;
  /** Namespaced support reference, e.g. H2001 for an external agent. */
  errorRef?: string;
  /** HTTP status the runtime returned (or would return) for this error. */
  httpStatus?: number;
  /**
   * Whether this code is a catch-all / under-classified bucket (e.g.
   * ProviderBizError, UpstreamHttpError, AgentRuntimeError, DatabasePersistError).
   * Monitoring tracks fallback-bucket volume to decide where finer codes are
   * still needed.
   */
  isFallback?: boolean;
  message?: string;
  /** Digits of the stable `E1001` / `C2002` (Cloud-only) reference; `type` tells which series. */
  numericId?: number;
  /** Transport-level retryability hint. */
  retryable?: boolean;
  severity?: ChatMessageErrorSeverity;
  type: ErrorType | IToolErrorType | ILobeAgentRuntimeErrorType;
}

export const ChatMessageErrorSchema = z.object({
  attribution: z.enum(['user', 'provider', 'harness', 'system']).optional(),
  body: z.any().optional(),
  errorRef: z.string().optional(),
  category: z.string().optional(),
  code: z.string().optional(),
  countAsFailure: z.boolean().optional(),
  httpStatus: z.number().optional(),
  isFallback: z.boolean().optional(),
  message: z.string().optional(),
  numericId: z.number().optional(),
  retryable: z.boolean().optional(),
  severity: z.enum(['info', 'warning', 'error', 'critical']).optional(),
  type: z.union([z.string(), z.number()]),
});

export interface ChatCitationItem {
  id?: string;
  onlyUrl?: boolean;
  title?: string;
  url: string;
}

/**
 * Message content part types for multimodal content support
 */
export interface MessageContentPartText {
  text: string;
  thoughtSignature?: string;
  type: 'text';
}

export interface MessageContentPartImage {
  image: string;
  thoughtSignature?: string;
  type: 'image';
}

export type MessageContentPart = MessageContentPartText | MessageContentPartImage;

/**
 * Original OpenAI Responses reasoning output item persisted verbatim so multi-turn
 * stateless requests can replay it unchanged. `encrypted_content` holds the
 * scope-serialized envelope produced by `serializeScopedSignature`, never the raw
 * provider payload.
 */
export interface ModelReasoningResponseItem {
  [key: string]: unknown;
  content?: Array<Record<string, unknown>>;
  encrypted_content?: string | null;
  id: string;
  status?: 'in_progress' | 'completed' | 'incomplete';
  summary: Array<{ text: string; type: 'summary_text' }>;
  type: 'reasoning';
}

export interface ModelReasoning {
  /**
   * Reasoning content, can be plain string or serialized JSON array of MessageContentPart[]
   */
  content?: string;
  /**
   * True when the read path projected `content` (and protocol replay fields)
   * away to save database egress; the UI fetches the stored reasoning on expand.
   */
  contentOmitted?: boolean;
  duration?: number;
  /**
   * Flag indicating if content is multimodal (serialized MessageContentPart[])
   */
  isMultimodal?: boolean;
  /**
   * True when a protocol-only reasoning row (`signature` / `responseItems` with
   * no renderable `content`) had its fields projected away in SQL. Keeps UI
   * cards hidden while telling export and browser-execution hydration to fetch
   * the full stored reasoning when lossless replay is required.
   */
  protocolOmitted?: boolean;
  /**
   * Complete OpenAI Responses reasoning items in original stream order; preferred
   * over the scalar `signature` when replaying to the Responses API
   */
  responseItems?: ModelReasoningResponseItem[];
  signature?: string;
  tempDisplayContent?: MessageContentPart[];
}

export const ModelReasoningResponseItemSchema = z
  .object({
    content: z.array(z.record(z.string(), z.unknown())).optional(),
    encrypted_content: z.string().nullish(),
    id: z.string(),
    status: z.enum(['in_progress', 'completed', 'incomplete']).optional(),
    summary: z.array(z.object({ text: z.string(), type: z.literal('summary_text') })),
    type: z.literal('reasoning'),
  })
  .passthrough();

export const ModelReasoningSchema = z.object({
  content: z.string().optional(),
  duration: z.number().optional(),
  isMultimodal: z.boolean().optional(),
  responseItems: z.array(ModelReasoningResponseItemSchema).optional(),
  signature: z.string().optional(),
});
