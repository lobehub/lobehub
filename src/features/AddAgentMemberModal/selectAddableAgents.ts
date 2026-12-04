import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { INBOX_SESSION_ID } from '@lobechat/const';
import type { SidebarAgentItem } from '@lobechat/types';

import { type AvailableAgentItem } from '@/services/agent';

const builtinAgentSlugs = new Set<string>(Object.values(BUILTIN_AGENT_SLUGS));

/**
 * The product-owned inbox (Lobe AI) is the one builtin the member picker may
 * admit: `addAgentsToGroup` now lets it join as a `referenced` member, so it
 * appears in the sidebar and is a valid pick. Every other builtin (the agent
 * builders, task agent, ...) is infrastructure that never surfaces in the
 * sidebar list anyway (`listedAgentWhere`), so this only ever matches the
 * inbox in practice — the slug check keeps the guard exact.
 */
export const isInboxAgentSlug = (slug?: string | null): boolean => slug === INBOX_SESSION_ID;

/** A reserved builtin other than the inbox: `addAgentsToGroup` refuses those. */
export const isReservedBuiltinSlug = (slug?: string | null): boolean =>
  !!slug && builtinAgentSlugs.has(slug) && slug !== INBOX_SESSION_ID;

/**
 * The picker's candidates from the sidebar agent list: agents only (no chat
 * groups), most recently updated first like `queryAgents`.
 */
export const toPickableAgents = (items: SidebarAgentItem[]): AvailableAgentItem[] => {
  const seen = new Set<string>();

  return items
    .filter((item) => {
      if (item.type !== 'agent' || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    })
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .map((item) => ({
      avatar: typeof item.avatar === 'string' ? item.avatar : null,
      backgroundColor: item.backgroundColor ?? null,
      description: item.description ?? null,
      id: item.id,
      isInbox: isInboxAgentSlug(item.slug),
      name: item.name ?? null,
      title: item.title,
    }));
};

/**
 * Agents the user may pick as new group members.
 *
 * The inbox is a valid pick now that `addAgentsToGroup` admits it as a
 * `referenced` member; only already-present members are excluded.
 */
export const selectAddableAgents = <T extends Pick<AvailableAgentItem, 'id'>>(
  agents: T[],
  existingMemberIds: string[],
): T[] => agents.filter((agent) => !existingMemberIds.includes(agent.id));
