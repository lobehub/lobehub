import { isSSRFBlockedError, ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';

import { BOT_WEBHOOK_CALLBACK_POLICY, BOT_WEBHOOK_HEADERS } from './protocol';
import { signWebhookPayload } from './signature';

export interface SignedWebhookResult {
  durationMs: number | null;
  error: string | null;
  /** A retry cannot succeed (e.g. the URL resolves to a private address). */
  permanent: boolean;
  responseBody: string | null;
  responseStatus: number | null;
}

export interface SignedWebhookRequest {
  /** The raw JSON body; the signature covers exactly these bytes. */
  body: string;
  /** Identifying headers (`X-LobeHub-Event-Type` …) sent alongside the signature. */
  headers?: Record<string, string>;
  secret: string;
  url: string;
}

const readCappedText = async (response: Response) => {
  try {
    const text = await response.text();
    return text.slice(0, BOT_WEBHOOK_CALLBACK_POLICY.maxResponseBodyBytes);
  } catch {
    return null;
  }
};

/**
 * POST one signed request to a developer-supplied URL; every outcome, a thrown error
 * included, becomes a result. Signs, times out and refuses private addresses.
 */
export const postSignedWebhook = async ({
  body,
  headers,
  secret,
  url,
}: SignedWebhookRequest): Promise<SignedWebhookResult> => {
  const timestamp = Math.floor(Date.now() / 1000);
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);

  try {
    // Only the SSRF-filtering fetch may reach a developer-supplied URL.
    const response = await ssrfSafeFetch(
      url,
      {
        body,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'LobeHub-Webhooks/1.0',
          ...headers,
          [BOT_WEBHOOK_HEADERS.signature]: signWebhookPayload(secret, timestamp, body),
          [BOT_WEBHOOK_HEADERS.timestamp]: String(timestamp),
        },
        method: 'POST',
        // A redirect would re-send the signed body to a URL the owner never registered.
        redirect: 'manual',
        signal: AbortSignal.timeout(BOT_WEBHOOK_CALLBACK_POLICY.timeoutMs),
      },
      { maxContentLength: BOT_WEBHOOK_CALLBACK_POLICY.maxResponseBodyBytes },
    );
    const responseBody = await readCappedText(response);
    const ok = response.status >= 200 && response.status < 300;
    return {
      durationMs: elapsed(),
      error: ok ? null : `HTTP ${response.status}`,
      permanent: false,
      responseBody,
      responseStatus: response.status,
    };
  } catch (error) {
    const durationMs = elapsed();
    if (isSSRFBlockedError(error))
      return {
        durationMs,
        error: 'Blocked: the URL resolves to a private or reserved address',
        permanent: true,
        responseBody: null,
        responseStatus: null,
      };
    const name = (error as { name?: string })?.name;
    const timedOut =
      name === 'TimeoutError' ||
      name === 'AbortError' ||
      (error instanceof Error && /timeout|aborted/i.test(error.message));
    return {
      durationMs,
      error: timedOut
        ? `Timed out after ${BOT_WEBHOOK_CALLBACK_POLICY.timeoutMs} ms`
        : error instanceof Error
          ? error.message.slice(0, 500)
          : 'Request failed',
      permanent: false,
      responseBody: null,
      responseStatus: null,
    };
  }
};
