const safeDecodeURIComponent = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/**
 * Extract the path suffix following the matched `/agent/:aid` segment,
 * supporting both personal (`/agent/:aid/...`) and workspace-prefixed
 * (`/:workspaceSlug/agent/:aid/...`) paths, case-insensitive `agent` segments,
 * and percent-encoded `:aid` segments (e.g. `/acme-team/AGENT/%69nbox/topic_123`).
 */
export const extractAgentRouteSuffix = (pathname: string, routeAid?: string): string => {
  if (!routeAid) return '';

  const segments = pathname.split('/');
  // Personal routes put `agent` at index 1 (`['', 'agent', aid, ...]`);
  // workspace-prefixed routes put it at index 2 (`['', slug, 'agent', aid, ...]`).
  const maxAgentIndex = Math.min(2, segments.length - 2);

  for (let i = 1; i <= maxAgentIndex; i += 1) {
    if (
      segments[i].toLowerCase() === 'agent' &&
      safeDecodeURIComponent(segments[i + 1]) === routeAid
    ) {
      const remaining = segments.slice(i + 2);
      return remaining.length > 0 ? `/${remaining.join('/')}` : '';
    }
  }

  return '';
};

/**
 * Build the workspace-relative redirect path for an agent slug route while
 * preserving any child path suffix, query string, and hash fragment.
 */
export const buildAgentSlugRedirectPath = ({
  hash,
  pathname,
  resolvedAgentId,
  routeAid,
  search,
}: {
  hash?: string;
  pathname: string;
  resolvedAgentId: string;
  routeAid?: string;
  search?: string;
}): string => {
  const suffix = extractAgentRouteSuffix(pathname, routeAid);
  const query = search ? (search.startsWith('?') ? search : `?${search}`) : '';
  const fragment = hash ? (hash.startsWith('#') ? hash : `#${hash}`) : '';

  return `/agent/${resolvedAgentId}${suffix}${query}${fragment}`;
};
