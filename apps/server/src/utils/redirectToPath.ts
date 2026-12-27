type RedirectStatus = 301 | 302 | 303 | 307 | 308;

/**
 * Redirects the browser to a path on the host it requested, with a relative `Location`.
 *
 * Behind a reverse proxy, a self-hosted Next.js standalone server builds `request.url` from its
 * bind address (`HOSTNAME=0.0.0.0`), so an absolute URL built from `request.url` would send the
 * browser to `http://0.0.0.0:<PORT>/...`. A relative `Location` (RFC 9110 §10.2.2) resolves
 * against the URL the browser actually requested, on every deployment.
 *
 * Only the path, query and fragment of `target` are kept, so it cannot leave the site.
 */
export const redirectToPath = (target: string | URL, status: RedirectStatus = 302): Response => {
  const url = new URL(target, 'http://localhost');
  // One leading slash: a `//host/...` path would be read as a protocol-relative URL.
  const path = url.pathname.replace(/^\/{2,}/, '/');

  return new Response(null, {
    headers: { Location: `${path}${url.search}${url.hash}` },
    status,
  });
};
