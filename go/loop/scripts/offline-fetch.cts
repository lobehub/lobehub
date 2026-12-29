// Replaces @lobechat/ssrf-safe-fetch in record-requests.mts: media comes from
// the recorded assets, never from the network. Any other address, such as a data
// URL, goes to the real package, which needs no network to answer it.
export const ssrfSafeFetch = async (url: unknown, init?: unknown) => {
  if (/^https?:/i.test(String(url).trim())) return (globalThis as any).recordDownload(String(url), init);
  const { pathToFileURL } = require('node:url');
  const file = `${(globalThis as any).recordRoot}/packages/ssrf-safe-fetch/index.ts`;
  return (await import(pathToFileURL(file).href)).ssrfSafeFetch(url, init);
};
export const createSsrfSafeFetch = () => ssrfSafeFetch;
export const createSsrfSafeDispatcher = () => undefined;
export const validateSsrfAddress = () => undefined;
export const findSSRFBlockedError = () => undefined;
export const isSSRFBlockedError = () => false;
export class SSRFBlockedError extends Error {}
