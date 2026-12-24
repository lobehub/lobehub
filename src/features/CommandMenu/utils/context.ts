import { parseRootSegment, RESERVED_ROOT_SEGMENTS } from '@/features/Workspace/rootSegments';

import { type Context, type MenuContext } from '../types';

/**
 * Configuration for context detection
 */
interface ContextConfig {
  captureSubPath?: boolean;
  matcher: RegExp;
  name: string;
  type: MenuContext;
}

/**
 * Strip a leading `/:workspaceSlug` prefix so route matching treats workspace
 * mirrors (`/:workspaceSlug/agent/...`) the same as personal routes (`/agent/...`).
 */
export const stripWorkspacePrefix = (pathname: string): string => {
  const first = parseRootSegment(pathname);
  if (!first || RESERVED_ROOT_SEGMENTS.has(first)) return pathname;

  const rest = pathname.slice(first.length + 1);
  return rest.startsWith('/') ? rest : '/';
};

/**
 * Extract the active agent id from either personal (`/agent/:id/...`) or
 * workspace-scoped (`/:workspaceSlug/agent/:id/...`) paths.
 */
export const extractAgentId = (pathname: string | null): string | undefined => {
  if (!pathname) return undefined;
  const normalized = stripWorkspacePrefix(pathname);
  const match = normalized.match(/^\/agent\/([^/?#]+)/);
  return match?.[1] || undefined;
};

/**
 * Context configurations - easily extensible for adding new contexts
 */
const CONTEXT_CONFIGS: ContextConfig[] = [
  {
    matcher: /^\/agent\/[^/]+(?:\/|$)/,
    name: 'Agent',
    type: 'agent',
  },
  {
    matcher: /^\/group\/[^/]+(?:\/|$)/,
    name: 'Group',
    type: 'group',
  },
  {
    matcher: /^\/image$/,
    name: 'Painting',
    type: 'painting',
  },
  {
    matcher: /^\/video$/,
    name: 'Video',
    type: 'video',
  },
  {
    captureSubPath: true,
    matcher: /^\/settings(?:\/([^/]+))?/,
    name: 'Settings',
    type: 'settings',
  },
  {
    captureSubPath: true,
    matcher: /^\/memory(?:\/([^/]+))?/,
    name: 'Memory',
    type: 'memory',
  },
  {
    captureSubPath: true,
    matcher: /^\/resource(?:\/([^/]+))?/,
    name: 'Resource',
    type: 'resource',
  },
  {
    captureSubPath: true,
    matcher: /^\/page(?:\/([^/]+))?/,
    name: 'Page',
    type: 'page',
  },
];

/**
 * Detects the current context based on pathname
 * @param pathname - The current pathname from react-router
 * @returns Context object if detected, undefined otherwise
 */
export const detectContext = (pathname: string): MenuContext => {
  const normalizedPathname = stripWorkspacePrefix(pathname);

  for (const config of CONTEXT_CONFIGS) {
    const match = normalizedPathname.match(config.matcher);

    if (match) {
      const context: Context = {
        name: config.name,
        type: config.type,
      };

      // Capture sub-path if configured
      if (config.captureSubPath && match[1]) {
        context.subPath = match[1];
      }

      return context.type;
    }
  }

  return 'general';
};
