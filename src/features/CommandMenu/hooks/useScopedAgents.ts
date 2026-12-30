import { INBOX_SESSION_ID } from '@lobechat/const';
import { agentDisplayName, agentSecondaryDisplayName } from '@lobechat/types';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentStore } from '@/store/agent';
import { agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/selectors';

export interface ScopedAgentOption {
  avatar?: string;
  backgroundColor?: string;
  id: string;
  isCurrent?: boolean;
  name: string;
  secondaryName?: string;
}

export interface FilteredAgentScopeResult {
  agents: ScopedAgentOption[];
  showAllOption: boolean;
}

export interface BuildScopedAgentOptionsInput {
  activeAgentId?: string;
  activeAgentMeta?: ReturnType<ReturnType<typeof agentSelectors.getAgentMetaById>>;
  allAgents: ReturnType<typeof homeAgentListSelectors.allAgents>;
  defaultName: string;
  detectedAgentId?: string;
  detectedAgentMeta?: ReturnType<ReturnType<typeof agentSelectors.getAgentMetaById>>;
  inboxAgentId?: string;
  inboxAvatar?: string;
  inboxTitle?: string;
}

/**
 * Pure option builder for CommandMenu's agent scope selector:
 * pins the route's detected agent first, then the inbox agent, then remaining agents.
 */
export const buildScopedAgentOptions = ({
  activeAgentId,
  activeAgentMeta,
  allAgents,
  defaultName,
  detectedAgentId,
  detectedAgentMeta,
  inboxAgentId,
  inboxAvatar,
  inboxTitle,
}: BuildScopedAgentOptionsInput): ScopedAgentOption[] => {
  const byId = new Map<string, ScopedAgentOption>();

  if (inboxAgentId) {
    byId.set(inboxAgentId, {
      avatar: inboxAvatar || undefined,
      id: inboxAgentId,
      name: inboxTitle || defaultName,
    });
  }

  for (const item of allAgents) {
    if (item.type !== 'agent' || item.slug === INBOX_SESSION_ID) continue;
    if (byId.has(item.id)) continue;
    const secondaryName = agentSecondaryDisplayName(item);
    byId.set(item.id, {
      avatar: typeof item.avatar === 'string' ? item.avatar : undefined,
      backgroundColor: item.backgroundColor ?? undefined,
      id: item.id,
      name: agentDisplayName(item, defaultName),
      ...(secondaryName ? { secondaryName } : {}),
    });
  }

  const ensureMeta = (id: string | undefined, meta: typeof activeAgentMeta) => {
    if (!id || byId.has(id) || !meta) return;
    const secondaryName = agentSecondaryDisplayName(meta);
    byId.set(id, {
      avatar: typeof meta.avatar === 'string' ? meta.avatar : undefined,
      backgroundColor: meta.backgroundColor ?? undefined,
      id,
      name: agentDisplayName(meta, defaultName),
      ...(secondaryName ? { secondaryName } : {}),
    });
  };

  ensureMeta(detectedAgentId, detectedAgentMeta);
  ensureMeta(activeAgentId, activeAgentMeta);

  const ordered: ScopedAgentOption[] = [];
  const pushIfPresent = (id: string | undefined) => {
    if (!id) return;
    const entry = byId.get(id);
    if (!entry) return;
    ordered.push(id === detectedAgentId ? { ...entry, isCurrent: true } : entry);
    byId.delete(id);
  };

  pushIfPresent(detectedAgentId);
  pushIfPresent(inboxAgentId);
  ordered.push(...byId.values());

  return ordered;
};

/**
 * Filters CommandMenu's agent scope options against a search query, matching
 * primary name, secondary display name (e.g. role title), and the "All agents" entry.
 */
export const filterScopedAgentOptions = (
  options: readonly ScopedAgentOption[],
  query: string,
  allAgentsLabel: string,
): FilteredAgentScopeResult => {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return { agents: [...options], showAllOption: true };
  }

  const showAllOption = allAgentsLabel.toLowerCase().includes(normalized);
  const agents = options.filter(
    (agent) =>
      agent.name.toLowerCase().includes(normalized) ||
      (agent.secondaryName?.toLowerCase().includes(normalized) ?? false),
  );

  return { agents, showAllOption };
};

/**
 * Resolves the selectable agent options for CommandMenu's scope dropdown,
 * pinning the route's detected agent first and the inbox agent next.
 */
export const useScopedAgents = (activeAgentId?: string, detectedAgentId?: string) => {
  const { t } = useTranslation('common');
  const inboxAgentId = useAgentStore(builtinAgentSelectors.inboxAgentId);
  const inboxTitle = useAgentStore(agentSelectors.inboxAgentDisplayName);
  const inboxAvatar = useAgentStore(agentSelectors.inboxAgentAvatar);
  const allAgents = useHomeStore(homeAgentListSelectors.allAgents);
  const activeAgentMeta = useAgentStore((s) =>
    activeAgentId ? agentSelectors.getAgentMetaById(activeAgentId)(s) : undefined,
  );
  const detectedAgentMeta = useAgentStore((s) =>
    detectedAgentId && detectedAgentId !== activeAgentId
      ? agentSelectors.getAgentMetaById(detectedAgentId)(s)
      : undefined,
  );

  const options = useMemo<ScopedAgentOption[]>(
    () =>
      buildScopedAgentOptions({
        activeAgentId,
        activeAgentMeta,
        allAgents,
        defaultName: t('defaultAgent'),
        detectedAgentId,
        detectedAgentMeta,
        inboxAgentId,
        inboxAvatar,
        inboxTitle,
      }),
    [
      activeAgentId,
      activeAgentMeta,
      allAgents,
      detectedAgentId,
      detectedAgentMeta,
      inboxAgentId,
      inboxAvatar,
      inboxTitle,
      t,
    ],
  );

  const activeAgent = useMemo<ScopedAgentOption | undefined>(() => {
    if (!activeAgentId) return undefined;
    const matched = options.find((item) => item.id === activeAgentId);
    if (matched) return matched;
    return {
      avatar: typeof activeAgentMeta?.avatar === 'string' ? activeAgentMeta.avatar : undefined,
      backgroundColor: activeAgentMeta?.backgroundColor ?? undefined,
      id: activeAgentId,
      name: agentDisplayName(activeAgentMeta, t('defaultAgent')),
    };
  }, [activeAgentId, activeAgentMeta, options, t]);

  return { activeAgent, options };
};
