import { OFFICIAL_DEVICE_GATEWAY_URL, OFFICIAL_URL } from '@lobechat/const';

export { OFFICIAL_AGENT_GATEWAY_URL } from '@lobechat/const';

/** API origin of LobeHub Cloud: every request the CLI sends goes here. */
export const OFFICIAL_SERVER_URL = 'https://api.lobehub.com';
/** Web origin of LobeHub Cloud: links the CLI prints for people to open. */
export const OFFICIAL_WEB_URL = 'https://lobehub.com';
export const OFFICIAL_GATEWAY_URL = OFFICIAL_DEVICE_GATEWAY_URL;

/**
 * Earlier official API origins. Settings, saved workspace scopes and gateway
 * entries written by older versions (or `LOBEHUB_SERVER` injected by an older
 * server) still name them, and they keep serving the same backend.
 */
const LEGACY_OFFICIAL_SERVER_URLS = new Set([OFFICIAL_URL]);

/** `url` with a legacy official origin replaced by `OFFICIAL_SERVER_URL`. */
export const canonicalServerUrl = (url: string): string =>
  LEGACY_OFFICIAL_SERVER_URLS.has(url) ? OFFICIAL_SERVER_URL : url;

/**
 * Web origin for links into the app on `serverUrl`: the official API origin
 * maps to `OFFICIAL_WEB_URL`; a self-hosted server serves both from one origin.
 */
export const webUrlForServer = (serverUrl: string): string => {
  let origin: string;
  try {
    // `origin` drops credentials a server URL may embed.
    origin = new URL(serverUrl).origin;
  } catch {
    return serverUrl;
  }
  return canonicalServerUrl(origin) === OFFICIAL_SERVER_URL ? OFFICIAL_WEB_URL : serverUrl;
};
