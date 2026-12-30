import urlJoin from 'url-join';

/** Everything up to the end of the host and port, then the rest. */
const ADDRESS = /^(\s*[a-z][\d+.a-z-]*:[/\\]*[^#/?\\]*)(.*)$/is;

/**
 * Changes what follows the host of an address, and never the host.
 *
 * The server checks the host of an address a user typed before a provider sees
 * it. A pattern applied to the whole address can cut into the host, or join the
 * path to it, and the request would go to a host nobody checked. So every
 * provider that adapts the address to an API goes through here.
 */
export const rewriteBaseURLPath = (baseURL: string, rewrite: (path: string) => string): string => {
  const [, origin, path] = ADDRESS.exec(baseURL) ?? [];
  // Relative to the page, or not an address at all: there is no host to keep.
  if (origin === undefined) return rewrite(baseURL);

  const next = rewrite(path);
  return origin + (next && !/^[#/?\\]/.test(next) ? `/${next}` : next);
};

/** Removes the part of the path that matches, usually a version or endpoint at its end. */
export const stripBaseURLPath = (baseURL: string, pattern: RegExp) =>
  rewriteBaseURLPath(baseURL, (path) => path.replace(pattern, ''));

/** Appends a path. `url-join` alone may drop the slash between the host and the path. */
export const joinBaseURL = (baseURL: string, path: string) =>
  rewriteBaseURLPath(baseURL, (base) => urlJoin(base, path));
