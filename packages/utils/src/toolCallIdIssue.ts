import { AgentRuntimeErrorType } from '@lobechat/types';

/**
 * Tool call ids that cannot be stored as-is.
 *
 * `message_plugins.tool_call_id` is btree-indexed, and Postgres refuses an
 * index entry past ~2.7 KB (SQLSTATE 54000), which rolls back the whole tool
 * message. Ids from real providers are short (`toolu_…` ≈ 30 chars, OpenAI
 * `call_…` ≤ 64, Mistral 9), so a multi-KB id always comes from something in
 * between — most often an LLM gateway that embeds Gemini's `thoughtSignature`
 * into the id as `<id>__thought__<base64 signature>` (LiteLLM's format, also
 * copied by other relays).
 */

/** Separator LiteLLM (and relays copying it) put between the id and the signature. */
export const THOUGHT_SIGNATURE_ID_SEPARATOR = '__thought__';

/** Normal provider ids stay well under this; anything longer is not a provider id. */
export const MAX_EXPECTED_TOOL_CALL_ID_LENGTH = 256;

/**
 * - `embedded_thought_signature`: a gateway appended a Gemini thought signature.
 * - `too_long`: abnormally long, with no recognizable cause.
 */
export type ToolCallIdIssue = 'embedded_thought_signature' | 'too_long';

const EMBEDDED_THOUGHT_SIGNATURE_PATTERN = /__thought__[\w+/=-]+/;

/**
 * Classify a tool call id. Only the `__thought__<signature>` shape counts as an
 * embedded signature; a long id without it is only `too_long`, so the
 * gateway-specific advice is never shown for an id it does not apply to.
 */
export const classifyToolCallId = (id: string | null | undefined): ToolCallIdIssue | undefined => {
  if (!id) return undefined;
  if (EMBEDDED_THOUGHT_SIGNATURE_PATTERN.test(id)) return 'embedded_thought_signature';
  if (id.length > MAX_EXPECTED_TOOL_CALL_ID_LENGTH) return 'too_long';
  return undefined;
};

export const TOOL_CALL_ID_TOO_LONG_ERROR_NAME = 'ToolCallIdTooLongError';

/**
 * Every {@link ToolCallIdTooLongError} message starts with this, so a client
 * holding only the wire error (code + message) can tell it apart from other 400s.
 */
export const TOOL_CALL_ID_TOO_LONG_MESSAGE_PREFIX = 'This tool call could not be saved:';

export const isToolCallIdTooLongMessage = (message: unknown): boolean =>
  typeof message === 'string' && message.startsWith(TOOL_CALL_ID_TOO_LONG_MESSAGE_PREFIX);

const buildMessage = (reason: ToolCallIdIssue, length: number): string =>
  reason === 'embedded_thought_signature'
    ? `${TOOL_CALL_ID_TOO_LONG_MESSAGE_PREFIX} its ID (${length} characters) is too long to store, ` +
      `because your upstream gateway embedded a Gemini thought signature in it ("${THOUGHT_SIGNATURE_ID_SEPARATOR}"). ` +
      'If the gateway is LiteLLM, set `thought_signature_in_tool_call_id: false` on the model (LiteLLM v1.109.0 or later); ' +
      'for any other gateway or relay, report this to its provider.'
    : `${TOOL_CALL_ID_TOO_LONG_MESSAGE_PREFIX} its ID (${length} characters) is too long to store.`;

/**
 * Thrown when storing a tool call failed because its id is too long to index.
 * The message is user-facing: it reaches the chat's error card unchanged.
 */
export class ToolCallIdTooLongError extends Error {
  /** Only the case with a known cause has a code of its own. */
  readonly errorType?: typeof AgentRuntimeErrorType.ToolCallIdEmbedsThoughtSignature;
  readonly reason: ToolCallIdIssue;
  readonly toolCallIdLength: number;

  constructor(toolCallId: string, options?: { cause?: unknown }) {
    const reason = classifyToolCallId(toolCallId) ?? 'too_long';
    super(buildMessage(reason, toolCallId.length), options);
    this.name = TOOL_CALL_ID_TOO_LONG_ERROR_NAME;
    this.reason = reason;
    if (reason === 'embedded_thought_signature')
      this.errorType = AgentRuntimeErrorType.ToolCallIdEmbedsThoughtSignature;
    this.toolCallIdLength = toolCallId.length;
  }
}

const MAX_CAUSE_DEPTH = 5;

/**
 * Find a {@link ToolCallIdTooLongError} in an error's cause chain. Matched by
 * name, not `instanceof`: the error crosses bundle boundaries (tRPC wraps it,
 * and app / worker bundles carry their own copy of the class).
 */
export const findToolCallIdTooLongError = (
  error: unknown,
):
  | Pick<ToolCallIdTooLongError, 'errorType' | 'message' | 'reason' | 'toolCallIdLength'>
  | undefined => {
  let current: unknown = error;
  for (let depth = 0; current && depth <= MAX_CAUSE_DEPTH; depth++) {
    if (
      typeof current === 'object' &&
      (current as { name?: unknown }).name === TOOL_CALL_ID_TOO_LONG_ERROR_NAME
    ) {
      return current as ToolCallIdTooLongError;
    }
    current = (current as { cause?: unknown }).cause;
  }
};

/** Postgres SQLSTATE `program_limit_exceeded`. */
const PG_PROGRAM_LIMIT_EXCEEDED = '54000';

/**
 * Whether a database error is an index entry over the size limit: btree's
 * `index row size N exceeds btree version 4 maximum 2704 …` or the generic
 * `index row requires N bytes, maximum size is 8191`. Both are SQLSTATE 54000;
 * the message check keeps other 54000s (e.g. too many columns) out.
 */
export const isIndexRowSizeError = (error: unknown): boolean => {
  let current: unknown = error;
  for (let depth = 0; current && depth <= MAX_CAUSE_DEPTH; depth++) {
    if (typeof current === 'object') {
      const { code, message } = current as { code?: unknown; message?: unknown };
      if (
        code === PG_PROGRAM_LIMIT_EXCEEDED &&
        typeof message === 'string' &&
        /index row (size|requires)/i.test(message)
      ) {
        return true;
      }
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
};
