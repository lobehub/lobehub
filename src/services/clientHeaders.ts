import { CLIENT_VERSION_HEADER, CURRENT_VERSION } from '@lobechat/const';

/**
 * Headers every client request carries. Kept apart from `_auth`, which reads provider keys from
 * the AI-infra store: a caller that only needs these must not bring that store, and the chat
 * store behind it, into its bundle.
 */
export const createClientHeaders = (initial?: HeadersInit) => {
  const headers = new Headers(initial);
  headers.set(CLIENT_VERSION_HEADER, CURRENT_VERSION);
  return headers;
};
