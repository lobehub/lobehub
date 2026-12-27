import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { OFFICIAL_SITE, OFFICIAL_URL } from '@lobechat/const';
import { ARTBOARD_BOARD_PARAM } from '@lobechat/types';

import { getIdFromIdentifier } from '@/utils/identifier';

const ROUTE_ROOTS = new Set([
  'acceptance',
  'agent',
  'artboards',
  'goal',
  'page',
  'resource',
  'skills',
  'task',
  'tasks',
  'verify',
]);
const BUILTIN_AGENT_SLUG_SET = new Set<string>(Object.values(BUILTIN_AGENT_SLUGS));
const NON_SPA_ROUTE_ROOTS = new Set(['_next', 'api', 'f', 'oidc', 'trpc', 'webapi']);
const SPA_ROUTE_ROOTS = new Set([
  'agent',
  'acceptance',
  'community',
  'marketplace',
  'apps',
  'eval',
  'goal',
  'group',
  'image',
  'memory',
  'page',
  'resource',
  'settings',
  // An agent-owned skill's own page (`/skills/:id`).
  'skills',
  'task',
  'tasks',
  'video',
  'verify',
]);

export type InternalLinkReference =
  | { acceptanceId: string; pathname: string; type: 'acceptance'; workspaceSlug?: string }
  | { agentId: string; pathname: string; type: 'agent'; workspaceSlug?: string }
  | {
      artboardId: string;
      /** The board the link opens the artboard at. */
      boardId?: string;
      pathname: string;
      type: 'artboard';
      workspaceSlug?: string;
    }
  | {
      agentId?: string;
      documentId: string;
      pathname: string;
      type: 'document';
      workspaceSlug?: string;
    }
  | { agentId?: string; goalId: string; pathname: string; type: 'goal'; workspaceSlug?: string }
  | { pathname: string; type: 'route'; workspaceSlug?: string }
  | { pathname: string; runId: string; type: 'verify'; workspaceSlug?: string }
  | {
      /** Known only from an agent-scoped link; `/skills/:id` looks its owner up. */
      agentId?: string;
      pathname: string;
      skillId: string;
      type: 'skill';
      workspaceSlug?: string;
    }
  | {
      agentId?: string;
      pathname: string;
      taskId: string;
      type: 'task';
      workspaceSlug?: string;
    };

const getRouteSegments = (pathname: string, workspaceSlugs: ReadonlySet<string>) => {
  const segments = pathname.split('/').filter(Boolean);

  if (ROUTE_ROOTS.has(segments[0])) return { segments, workspaceSlug: undefined };
  if (workspaceSlugs.has(segments[0]) && ROUTE_ROOTS.has(segments[1])) {
    return { segments: segments.slice(1), workspaceSlug: segments[0] };
  }

  return null;
};

const isInternalHost = (url: URL, currentOrigin?: string) => {
  const officialHosts = new Set([new URL(OFFICIAL_SITE).host, new URL(OFFICIAL_URL).host]);
  if (!currentOrigin) return officialHosts.has(url.host);

  try {
    const originUrl = new URL(currentOrigin);
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
      return officialHosts.has(url.host);
    }

    return (
      url.host === originUrl.host ||
      (officialHosts.has(originUrl.host) && officialHosts.has(url.host))
    );
  } catch {
    return false;
  }
};

/**
 * Whether a link's visible text is just the pasted address rather than
 * something a human wrote. Only such a label may be replaced by the entity's
 * resolved title; authored link text is the author's choice and stays.
 *
 * Exact equality, not a URL-shaped prefix test: for an autolink the rehype
 * pass sets the label to the canonical form, which for an internal link IS
 * the href — while `[https://docs.example](/task/1)` is authored text that
 * merely looks like a URL and must survive.
 */
export const isBareLinkLabel = (label: string, href: string) => label === href;

/**
 * Whether a link's visible text only repeats the entity's own id. Agents link
 * the goal an `lh goal create` printed as `[goal_xxx](…/goal/goal_xxx)`; the id
 * says no more than the URL does, so it is resolved to the title like one.
 */
export const isEntityIdLabel = (label: string, reference: InternalLinkReference) =>
  (reference.type === 'goal' && label === reference.goalId) ||
  (reference.type === 'skill' && label === reference.skillId);

/**
 * Parse a LobeHub route into a semantic entity reference.
 *
 * A link scoped to the active workspace (`/lobehub/page/...` while `lobehub`
 * is active) addresses the same scope as an unprefixed one, so its slug is
 * normalized away: it then opens in-context like any same-scope entity instead
 * of escaping to a full-page navigation.
 */
export const parseInternalLink = (
  href: string | undefined,
  currentOrigin?: string,
  workspaceSlugs: readonly string[] = [],
  activeWorkspaceSlug?: string | null,
): InternalLinkReference | null => {
  const reference = parseInternalLinkReference(href, currentOrigin, workspaceSlugs);
  if (!reference?.workspaceSlug || reference.workspaceSlug !== activeWorkspaceSlug) {
    return reference;
  }

  const { workspaceSlug, ...rest } = reference;
  const prefix = `/${workspaceSlug}`;
  const pathname = rest.pathname.startsWith(`${prefix}/`)
    ? rest.pathname.slice(prefix.length)
    : rest.pathname;

  return { ...rest, pathname } as InternalLinkReference;
};

const parseInternalLinkReference = (
  href: string | undefined,
  currentOrigin: string | undefined,
  workspaceSlugs: readonly string[],
): InternalLinkReference | null => {
  if (!href) return null;

  const isRootRelative = href.startsWith('/') && !href.startsWith('//');
  let url: URL;

  try {
    url = new URL(href, currentOrigin || OFFICIAL_URL);
  } catch {
    return null;
  }

  if (!isRootRelative && !isInternalHost(url, currentOrigin)) return null;

  const route = getRouteSegments(url.pathname, new Set(workspaceSlugs));
  const pathname = `${url.pathname}${url.search}${url.hash}`;

  if (!route) {
    const rootSegment = url.pathname.split('/').find(Boolean);

    if (
      !rootSegment ||
      NON_SPA_ROUTE_ROOTS.has(rootSegment) ||
      (!SPA_ROUTE_ROOTS.has(rootSegment) && !workspaceSlugs.includes(rootSegment))
    ) {
      return null;
    }

    const workspaceSlug = workspaceSlugs.includes(rootSegment) ? rootSegment : undefined;

    return { pathname, type: 'route', ...(workspaceSlug ? { workspaceSlug } : {}) };
  }

  const { segments, workspaceSlug } = route;

  if (segments[0] === 'acceptance' && segments[1]) {
    return {
      acceptanceId: segments[1],
      pathname,
      type: 'acceptance',
      ...(workspaceSlug ? { workspaceSlug } : {}),
    };
  }

  // An artboard's own page (`/artboards/:id`) is the link replies and the CLI
  // hand out; older replies still carry `/resource/artboards/:id`, which
  // redirects there. The conversation opens either beside itself instead.
  const artboardId =
    segments[0] === 'artboards' && segments[1] && !segments[2]
      ? segments[1]
      : segments[0] === 'resource' && segments[1] === 'artboards' && segments[2] && !segments[3]
        ? segments[2]
        : undefined;
  if (artboardId) {
    const boardId = url.searchParams.get(ARTBOARD_BOARD_PARAM);
    return {
      artboardId,
      ...(boardId ? { boardId } : {}),
      pathname,
      type: 'artboard',
      ...(workspaceSlug ? { workspaceSlug } : {}),
    };
  }

  if (segments[0] === 'goal' && segments[1]) {
    return {
      goalId: segments[1],
      pathname,
      type: 'goal',
      ...(workspaceSlug ? { workspaceSlug } : {}),
    };
  }

  if (segments[0] === 'page' && segments[1]) {
    return {
      documentId: getIdFromIdentifier(segments[1], 'docs'),
      pathname,
      type: 'document',
      ...(workspaceSlug ? { workspaceSlug } : {}),
    };
  }

  // An agent-owned skill's own page: the link a created or updated skill is
  // reported with. The bare `/skills` is a list, so it stays a route.
  if (segments[0] === 'skills' && segments[1] && !segments[2]) {
    return {
      pathname,
      skillId: segments[1],
      type: 'skill',
      ...(workspaceSlug ? { workspaceSlug } : {}),
    };
  }

  if (segments[0] === 'task' && segments[1]) {
    return {
      pathname,
      taskId: segments[1],
      type: 'task',
      ...(workspaceSlug ? { workspaceSlug } : {}),
    };
  }

  if (segments[0] === 'verify' && segments[1]) {
    return {
      pathname,
      runId: segments[1],
      type: 'verify',
      ...(workspaceSlug ? { workspaceSlug } : {}),
    };
  }

  if (segments[0] === 'agent' && segments[1]) {
    if (BUILTIN_AGENT_SLUG_SET.has(segments[1])) return { pathname, type: 'route' };

    const agentId = segments[1];

    if (segments[2] === 'docs' && segments[3]) {
      return {
        agentId,
        documentId: getIdFromIdentifier(segments[3], 'docs'),
        pathname,
        type: 'document',
        ...(workspaceSlug ? { workspaceSlug } : {}),
      };
    }

    if (segments[2] === 'goal' && segments[3]) {
      return {
        agentId,
        goalId: segments[3],
        pathname,
        type: 'goal',
        ...(workspaceSlug ? { workspaceSlug } : {}),
      };
    }

    if (segments[2] === 'skills' && segments[3] && !segments[4]) {
      return {
        agentId,
        pathname,
        skillId: segments[3],
        type: 'skill',
        ...(workspaceSlug ? { workspaceSlug } : {}),
      };
    }

    if (segments[2] === 'task' && segments[3]) {
      return {
        agentId,
        pathname,
        taskId: segments[3],
        type: 'task',
        ...(workspaceSlug ? { workspaceSlug } : {}),
      };
    }

    if (segments.length === 2) {
      return { agentId, pathname, type: 'agent', ...(workspaceSlug ? { workspaceSlug } : {}) };
    }
  }

  return { pathname, type: 'route', ...(workspaceSlug ? { workspaceSlug } : {}) };
};
