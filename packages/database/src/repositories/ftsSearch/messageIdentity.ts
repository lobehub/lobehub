import { normalizeInboxAgentMeta, resolveAgentLabel } from '../../utils/inboxAgent';
import type { FtsSearchAgentMeta } from './types';

export interface FtsSearchAgentRow {
  avatar: string | null;
  backgroundColor: string | null;
  id?: string | null;
  name: string | null;
  slug: string | null;
  title: string | null;
}

export const DEFAULT_MESSAGE_AGENT_LABEL = 'General Chat';

/**
 * Builds the normalized agent identity payload shared by PostgreSQL and
 * Elasticsearch search hydration so inbox defaults and personal names agree.
 */
export const buildFtsSearchAgentMeta = (row: FtsSearchAgentRow): FtsSearchAgentMeta => {
  const meta = normalizeInboxAgentMeta(
    { avatar: row.avatar, title: row.title },
    { slug: row.slug },
  );

  return {
    avatar: meta.avatar,
    backgroundColor: row.backgroundColor,
    ...(row.id ? { id: row.id } : {}),
    name: row.name,
    title: meta.title,
  };
};

/**
 * Resolves the owning agent metadata and display label for a message search hit.
 * Prefers the message's direct agent and falls back to its parent topic's agent
 * (for older rows whose message row omits `agent_id`).
 */
export const resolveFtsMessageAgent = (
  primary: FtsSearchAgentRow | null,
  fallback: FtsSearchAgentRow | null = null,
): { agent: FtsSearchAgentMeta | null; description: string } => {
  const selected = primary ?? fallback;
  if (!selected) {
    return { agent: null, description: DEFAULT_MESSAGE_AGENT_LABEL };
  }

  return {
    agent: buildFtsSearchAgentMeta(selected),
    description: resolveAgentLabel(selected, DEFAULT_MESSAGE_AGENT_LABEL),
  };
};
