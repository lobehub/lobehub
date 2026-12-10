import { REQUEST_CLIENTS, type RequestClient } from '@lobechat/types';

import {
  LOBEHUB_DESKTOP_CLIENT_ID,
  LOBOT_DESKTOP_CLIENT_ID,
  LOBOT_MOBILE_CLIENT_ID,
} from './desktop';

/** OIDC client the LobeHub mobile app signs in with. */
export const LOBEHUB_MOBILE_CLIENT_ID = 'lobehub-mobile';

export { REQUEST_CLIENTS } from '@lobechat/types';

const LOBOT_CLIENT_IDS: ReadonlySet<string> = new Set([
  LOBOT_DESKTOP_CLIENT_ID,
  LOBOT_MOBILE_CLIENT_ID,
]);

const LOBEHUB_CLIENT_IDS: ReadonlySet<string> = new Set([
  LOBEHUB_DESKTOP_CLIENT_ID,
  LOBEHUB_MOBILE_CLIENT_ID,
]);

/**
 * Maps the `client_id` of a verified OIDC token to the product it belongs to.
 * No client id (a web session, or a server-started run with nothing recorded)
 * counts as LobeHub.
 */
export const resolveRequestClient = (oidcClientId?: string | null): RequestClient => {
  if (!oidcClientId) return 'lobehub';
  if (LOBOT_CLIENT_IDS.has(oidcClientId)) return 'lobot';
  if (LOBEHUB_CLIENT_IDS.has(oidcClientId)) return 'lobehub';
  return 'other';
};

/** Narrows a stored value (operation row, message or task metadata) to a known client. */
export const parseRequestClient = (value: unknown): RequestClient | undefined =>
  typeof value === 'string' && (REQUEST_CLIENTS as readonly string[]).includes(value)
    ? (value as RequestClient)
    : undefined;
