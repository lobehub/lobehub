import { getBusinessTrpcHeaders } from '@/business/client/trpc-headers';
import { isDesktop } from '@/const/version';

import {
  parseRealtimeAsrSessionResponse,
  REALTIME_ASR_SESSION_PROFILE,
  type RealtimeAsrSessionResponse,
  RealtimeDictationError,
} from './contract';

const mapSessionError = (status: number) => {
  if (status === 401 || status === 403) return new RealtimeDictationError('AUTH_FAILED', false);
  if (status === 402) return new RealtimeDictationError('PROVIDER_BILLING_BLOCKED', false);
  if (status === 429) return new RealtimeDictationError('SESSION_LIMIT_EXCEEDED', true);
  if (status === 404) return new RealtimeDictationError('PROVIDER_NOT_CONFIGURED', false);
  if (status >= 500) return new RealtimeDictationError('PROVIDER_UNAVAILABLE', true);
  return new RealtimeDictationError('SESSION_CREATE_FAILED', false);
};

export const createRealtimeAsrSession = async (
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<RealtimeAsrSessionResponse> => {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const businessHeaders = await getBusinessTrpcHeaders();
  for (const [key, value] of Object.entries(businessHeaders)) headers.set(key, value);

  const request = async (extended: boolean) => {
    try {
      return await fetcher('/webapi/asr/realtime/session', {
        body: JSON.stringify({
          platform: isDesktop ? 'desktop' : 'web',
          ...(extended ? { sessionProfile: REALTIME_ASR_SESSION_PROFILE } : {}),
        }),
        headers,
        method: 'POST',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new RealtimeDictationError('NETWORK_DISCONNECTED', true);
    }
  };

  // Ask for the 5 minute profile. A Cloud that predates it rejects the unknown
  // field with 400; fall back to a v1 session, which the client relays.
  let response = await request(true);
  if (response.status === 400) response = await request(false);

  if (!response.ok) throw mapSessionError(response.status);

  try {
    return parseRealtimeAsrSessionResponse(await response.json());
  } catch (error) {
    if (error instanceof RealtimeDictationError) throw error;
    throw new RealtimeDictationError('PROTOCOL_ERROR', false);
  }
};
