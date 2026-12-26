import type { ClaudeCodeControlRequest, ClaudeCodeControlRequestHandle } from './liveInput';
import { waitForControlAnswer } from './stopTask';

export const CANCEL_QUEUED_MESSAGE_ANSWER_TIMEOUT_MS = 5000;

/**
 * Take back a user message written into a live session that Claude Code has
 * not read yet: `cancel_async_message` drops it from Claude Code's command
 * queue by the uuid it was written under.
 *
 * @returns true when it was dropped (it will never be read or replayed),
 *   false when Claude Code already took it into a turn
 * @throws When the input is closed, Claude Code refuses or never answers, or
 *   `signal` aborts first.
 */
export const cancelClaudeCodeQueuedMessage = async (
  send: (request: ClaudeCodeControlRequest) => ClaudeCodeControlRequestHandle | undefined,
  uuid: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<boolean> => {
  const sent = send({ message_uuid: uuid, subtype: 'cancel_async_message' });
  if (!sent) throw new Error('The Claude Code session no longer takes input');

  const answer = await waitForControlAnswer(
    sent.response,
    options.timeoutMs ?? CANCEL_QUEUED_MESSAGE_ANSWER_TIMEOUT_MS,
    options.signal,
    'Claude Code did not answer the cancel request in time',
  );
  if (answer.subtype === 'error') throw new Error(answer.error);
  return answer.response?.cancelled === true;
};
