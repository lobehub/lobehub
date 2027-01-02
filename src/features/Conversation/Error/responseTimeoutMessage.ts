import { isRecord } from '@lobechat/utils/object';
import type { TFunction } from 'i18next';

type ErrorT = TFunction<['error', 'modelRuntime']>;

const toMinutes = (ms: unknown) =>
  typeof ms === 'number' && ms > 0 ? Math.max(1, Math.round(ms / 60_000)) : undefined;

/**
 * Says what the provider failed to do, so a stop after minutes of silence does not
 * read as an answer that was cut off for being slow.
 */
export const getResponseTimeoutMessage = (t: ErrorT, body: unknown, provider: string) => {
  if (!isRecord(body)) return;

  const waited = toMinutes(body.elapsedMs);
  // How long it was silent; the whole call also counts the time it was answering.
  const silent = toMinutes(body.timeoutMs);

  switch (body.stage) {
    case 'first_chunk': {
      if (!waited) return;
      return t('ProviderResponseTimeoutFirstChunk', {
        minutes: waited,
        ns: 'modelRuntime',
        provider,
      });
    }
    case 'stream_idle': {
      if (!silent) return;
      return t('ProviderResponseTimeoutStreamIdle', {
        minutes: silent,
        ns: 'modelRuntime',
        provider,
      });
    }
    case 'too_slow': {
      if (!waited) return;
      return t('ProviderResponseTimeoutTooSlow', {
        minutes: waited,
        ns: 'modelRuntime',
        provider,
      });
    }
  }
};
