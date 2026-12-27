import { AGENT_CHAT_URL } from '@lobechat/const';
import { useMemo } from 'react';

import { useActiveLocation } from '@/hooks/useActiveLocation';

const AGENT_PATH = /^(?:\/[^/]+)*?\/agent\/[^/]+\/(.+)$/;

/**
 * Pages are named in plain lowercase words (`self-evolving`), record ids never are (`tpc_…`,
 * uuids, nanoids). Telling them apart by shape means a new page is carried over without being
 * listed here.
 */
const PAGE_NAME = /^[a-z]+(?:-[a-z]+)*$/;

/** Detail routes that do not share the name of the list they belong to. */
const DETAIL_LISTS: Record<string, string> = { goal: 'goals', task: 'tasks' };

/**
 * Query parameters holding a record id: a conversation, or a visitor's on the share page. Told
 * apart by name, since the value of any other parameter can be free text such as a search.
 */
const RECORD_PARAMS = ['channel', 'conversation', 'portalThread', 'thread', 'topic'];

/**
 * The same page on another agent: only the agent id in the URL changes, so
 * `/agent/A/character` leads to `/agent/B/character`.
 *
 * A topic, document, task, … belongs to the previous agent, so the URL is cut at the first record
 * id: a detail page leads to its list, a topic to the chat. A query is kept with its page unless it
 * points at such a record.
 *
 * The result has no workspace prefix; workspace-aware links and navigation add it.
 */
export const resolvePreservedAgentUrl = (
  { pathname, search = '' }: { pathname: string; search?: string },
  agentId: string,
): string => {
  const segments = AGENT_PATH.exec(pathname)?.[1].split('/').filter(Boolean) ?? [];
  const idIndex = segments.findIndex((segment) => !PAGE_NAME.test(segment));
  const page = idIndex === -1 ? segments : segments.slice(0, idIndex);
  if (page.length === 0) return AGENT_CHAT_URL(agentId, false);

  const [first, ...rest] = page;
  const path = [AGENT_CHAT_URL(agentId, false), DETAIL_LISTS[first] ?? first, ...rest].join('/');
  const params = new URLSearchParams(search);
  const keepSearch = idIndex === -1 && !RECORD_PARAMS.some((name) => params.has(name));

  return keepSearch ? `${path}${search}` : path;
};

export const usePreservedAgentUrl = (agentId: string): string => {
  const { pathname, search } = useActiveLocation();
  return useMemo(
    () => resolvePreservedAgentUrl({ pathname, search }, agentId),
    [agentId, pathname, search],
  );
};
