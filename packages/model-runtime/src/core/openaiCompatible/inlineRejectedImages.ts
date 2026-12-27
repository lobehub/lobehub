import { AgentRuntimeErrorType } from '@lobechat/types';

import { matchErrorPattern } from '../../errors/match';
import type { OpenAIChatMessage } from '../../types';
import { inlineImagesWithinBudget } from '../contextBuilders/inlineImageBudget';

/** The user is already waiting on a failed request, so a stalled image host must not hold it. */
const DOWNLOAD_TIMEOUT_MS = 15_000;

const URL_REJECTED_CODES = new Set<string | undefined>([
  AgentRuntimeErrorType.RemoteMediaDownloadFailed,
  AgentRuntimeErrorType.RemoteMediaDownloadTimeout,
]);

const hasRemoteImage = (messages: OpenAIChatMessage[]) =>
  messages.some(
    ({ content }) =>
      Array.isArray(content) &&
      content.some((part) => part.type === 'image_url' && /^https?:/i.test(part.image_url.url)),
  );

/**
 * The conversation with its images inlined, when the upstream refused the request because it
 * could not fetch one of their URLs; `undefined` for any other failure.
 *
 * Images normally go out as URLs, which keeps requests small, but the upstream has to reach our
 * file host. One fetch it cannot complete fails every later turn too, since the image stays in
 * the history. An image we cannot download either becomes text.
 */
export const inlineRejectedImages = async (
  error: unknown,
  messages: OpenAIChatMessage[],
): Promise<OpenAIChatMessage[] | undefined> => {
  const message = error instanceof Error ? error.message : undefined;
  if (!message || !hasRemoteImage(messages)) return;
  if (!URL_REJECTED_CODES.has(matchErrorPattern({ message })?.code)) return;

  return inlineImagesWithinBudget(messages, {
    downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
    omitUnavailable: true,
  });
};
