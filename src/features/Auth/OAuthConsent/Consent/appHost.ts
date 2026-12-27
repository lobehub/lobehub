/** A client that is identified by the URL of its metadata, not by an id that LobeHub gave it. */
const isUrlClient = (clientId: string) => /^https:\/\//i.test(clientId);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

const webUrlOf = (address?: string) => {
  if (!address) return undefined;
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Where the app comes from, shown under the title; undefined for custom schemes. Anyone can write
 * any name into the metadata of a URL client, so the host of its URL is all that tells who it is.
 * Any other app is known by the host it sends the user back to.
 */
export const appHostOf = (clientId: string, redirectUri?: string): string | undefined =>
  webUrlOf(isUrlClient(clientId) ? clientId : redirectUri)?.host;

/**
 * Whether a program on the user's computer gets the answer for a URL client. Any program there
 * could use the client's name, so the user should only go on after starting the sign-in.
 */
export const answersProgramOnDevice = (clientId: string, redirectUri?: string): boolean =>
  isUrlClient(clientId) && LOOPBACK_HOSTS.has(webUrlOf(redirectUri)?.hostname ?? '');
