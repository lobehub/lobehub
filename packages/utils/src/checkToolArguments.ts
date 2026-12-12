import { detectTruncatedJSON } from './detectTruncatedJSON';

export type ToolArgumentsErrorCode = 'INVALID_JSON_ARGUMENTS' | 'TRUNCATED_ARGUMENTS';

export interface ToolArgumentsError {
  code: ToolArgumentsErrorCode;
  /** Tool result content for the model: the explanation plus the raw arguments string. */
  content: string;
  /** Short explanation, without the raw arguments. */
  message: string;
}

const isValidJSON = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/**
 * Check a tool call's raw arguments string before the tool is dispatched.
 *
 * Returns an error when the string is not valid JSON, so the caller returns it
 * to the model instead of running the tool with `{}`, no arguments, or a
 * `partial-json` repair of a half-written payload. Empty strings pass: whether
 * an API accepts no arguments is the caller's decision.
 */
export const checkToolArguments = (argsStr: string | undefined): ToolArgumentsError | undefined => {
  if (!argsStr?.trim() || isValidJSON(argsStr)) return;

  const truncationReason = detectTruncatedJSON(argsStr);

  // The truncation cause is unknown here: an exhausted output budget and an
  // upstream that closed the stream early look identical. Naming max_tokens made
  // models tell users the platform caps output and that they should raise a
  // setting, which was wrong for interrupted streams, so the message lists both
  // causes and asks the model not to assert either one.
  const message = truncationReason
    ? `The tool call arguments JSON appears to be truncated (${truncationReason}), ` +
      `so the tool was not invoked. The output was cut off before the call was complete, ` +
      `either because the output length limit was reached or because the response stream ` +
      `was interrupted; the cause cannot be determined here, so do not tell the user it ` +
      `was a specific limit or setting. ` +
      `If the arguments carry large content, split it into smaller pieces across several calls. ` +
      `Do not resend the same truncated arguments.`
    : `The tool call arguments string is not valid JSON and could not be parsed, ` +
      `so the tool was not invoked. Fix the JSON syntax and try again.`;

  return {
    code: truncationReason ? 'TRUNCATED_ARGUMENTS' : 'INVALID_JSON_ARGUMENTS',
    // Echo the raw string so the model sees exactly what it produced.
    content: `${message}\n\nThe received arguments string was:\n${argsStr}`,
    message,
  };
};
