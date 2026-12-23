import { truncateToolResult } from '@lobechat/prompts/toolResult';

import { classifyToolError, getToolAccessDeniedError } from './errorClassification';

/**
 * Hard bound on the `error.message` of a failed tool call. The (already
 * truncated) `content` is what the LLM reads; the error is metadata, so it
 * never needs the full payload — and an unbounded one is dangerous: a tool
 * that fails with megabytes of output (e.g. `rm -rf` on a read-only sandbox
 * FS, one `cannot remove` line per file) rides the step's `nextContext` into
 * the QStash publish body and blows the provider's 10 MB message quota, which
 * fails the whole operation at the step boundary instead of just that one tool
 * call. Deliberately NOT subject to `skipResultTruncation` — that opt-out is
 * about the LLM context budget, this is a transport safety bound.
 */
const TOOL_ERROR_MESSAGE_MAX_LENGTH = 4000;

const clampErrorMessage = (message: string | undefined): string | undefined =>
  message === undefined ? undefined : truncateToolResult(message, TOOL_ERROR_MESSAGE_MAX_LENGTH);

export const normalizeExecutionError = (error: unknown, fallbackMessage: string) => {
  const normalized = classifyToolError(error || fallbackMessage);
  // Classification reads the raw error above; only the carried copy is clamped.
  const message = clampErrorMessage(fallbackMessage || normalized.message);

  if (error && typeof error === 'object') {
    if (error instanceof Error) {
      return {
        code: normalized.code,
        kind: normalized.kind,
        message: clampErrorMessage(error.message) || message,
        name: error.name,
      };
    }

    const plainError = error as Record<string, unknown>;

    return {
      ...plainError,
      code: (plainError.code as string | undefined) || normalized.code,
      // A runtime may know that side effects already happened; retry keywords
      // must not override its explicit refusal to replay the operation.
      kind: plainError.kind === 'stop' ? 'stop' : normalized.kind,
      message: clampErrorMessage(plainError.message as string | undefined) || message,
    };
  }

  if (typeof error === 'string') {
    return { code: normalized.code, kind: normalized.kind, message: clampErrorMessage(error) };
  }

  return { code: normalized.code, kind: normalized.kind, message };
};

/**
 * What a failed call stores and what the model reads: a refusal explains itself
 * in the content, and the error always has the shape of
 * {@link normalizeExecutionError}.
 */
export const settleFailedResult = <
  T extends { content: string; error?: unknown; errorData?: unknown },
>(
  result: T,
): T => {
  const denial = getToolAccessDeniedError(result.errorData ?? result.error, result.content);
  const settled = denial
    ? { ...result, content: JSON.stringify({ error: denial }), error: denial }
    : result;

  return {
    ...settled,
    error: normalizeExecutionError(settled.errorData ?? settled.error, settled.content),
  };
};
