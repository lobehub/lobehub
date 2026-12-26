import { OIDC_ROUTES } from './routes';

/**
 * Whether an interaction can be started over at the authorization endpoint. A device-flow
 * interaction (`lh login`) has no authorization request to restart: its client may have no
 * response types at all, and the pending device code is only reachable through its own
 * verification page.
 */
export const canRestartAuthorization = (details: { deviceCode?: unknown }) => !details.deviceCode;

/** `directUrl`: see `OidcInteraction`. */
interface Entry {
  directUrl?: string;
}

/**
 * Where the browser goes on after an answer. The gateway rewrites Host on the way to this server,
 * so it cannot tell which public origin the browser is on; a relative location keeps the browser
 * on the one that holds the interaction cookies. An authorization on the OIDC service's own domain
 * has its cookie there.
 */
export const resumeLocation = (resume: string, { directUrl }: Entry) => {
  if (directUrl) return resume;
  const { hash, pathname, search } = new URL(resume);
  return `${pathname}${search}${hash}`;
};

/**
 * The authorization request an interaction was started from, as a URL that starts it over. Used when the interaction cannot finish as it stands (another account, a stale provider
 * session) and the browser should go through the provider again with the same request.
 */
export const restartAuthorizationUrl = ({
  directUrl,
  params,
}: Entry & { params: Record<string, unknown> }) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    // Multi-valued parameters such as `resource` arrive as arrays.
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'string') query.append(key, item);
    }
  }
  return `${directUrl ? `${directUrl}/auth` : OIDC_ROUTES.authorization}?${query}`;
};
