import { AgentRuntimeErrorType } from '@lobechat/types';

import { matchErrorPattern } from '../../errors/match';
import type { OpenAIChatMessage } from '../../types';
import { inlineImagesWithinBudget } from './inlineImageBudget';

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

/** The upstream says it could not fetch the URL, or takes no URL at all. */
export const isImageUrlRejection = (error: unknown) => {
  const message = error instanceof Error ? error.message : undefined;
  return !!message && URL_REJECTED_CODES.has(matchErrorPattern({ message })?.code);
};

/**
 * The conversation with its images inlined, when the upstream refused the request because of
 * one of their URLs (`isRejection` decides); `undefined` for any other failure.
 *
 * Images normally go out as URLs, which keeps requests small, but the upstream has to reach our
 * file host. One fetch it cannot complete fails every later turn too, since the image stays in
 * the history. An image we cannot download either becomes text.
 */
export const inlineRejectedImages = async (
  error: unknown,
  messages: OpenAIChatMessage[],
  isRejection: (error: unknown) => boolean = isImageUrlRejection,
): Promise<OpenAIChatMessage[] | undefined> => {
  if (!hasRemoteImage(messages) || !isRejection(error)) return;

  return inlineImagesWithinBudget(messages, {
    downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
    omitUnavailable: true,
  });
};
