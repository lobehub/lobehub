import { type KnowledgeBaseStoreState } from '@/store/library/initialState';
import type { KnowledgeBaseItem } from '@/types/knowledgeBase';

import {
  AGENT_SPACE_LIST_KEY,
  knowledgeBaseListKey,
  type KnowledgeBaseVisibility,
} from './projection';

const activeKnowledgeBaseId = (s: KnowledgeBaseStoreState) => s.activeKnowledgeBaseId;

/** One KB by id — backed by the `knowledgeBaseItem` replica. */
const getKnowledgeBaseById = (id: string) => (s: KnowledgeBaseStoreState) =>
  s.knowledgeBaseDetailMap[id];

const getKnowledgeBaseNameById = (id: string) => (s: KnowledgeBaseStoreState) =>
  getKnowledgeBaseById(id)(s)?.name;

/**
 * Whether a library is dedicated to one agent. Its documents belong to that agent, so
 * they cannot be moved out of it; the server refuses it too.
 */
const isAgentLibrary = (id?: string) => (s: KnowledgeBaseStoreState) =>
  !!id && getKnowledgeBaseById(id)(s)?.type === 'agent';

/** Whether the user deleted this library in this session. */
const isKnowledgeBaseDeleted = (id?: string) => (s: KnowledgeBaseStoreState) =>
  !!id && s.deletedKnowledgeBaseIds.includes(id);

/** The filtered copy of each list, so a selector keeps returning the same array. */
const visibleLists = new WeakMap<
  KnowledgeBaseItem[],
  { deletedIds: string[]; list: KnowledgeBaseItem[] }
>();

const withoutDeleted = (list: KnowledgeBaseItem[], deletedIds: string[]) => {
  if (!list.some((kb) => deletedIds.includes(kb.id))) return list;

  const cached = visibleLists.get(list);
  if (cached?.deletedIds === deletedIds) return cached.list;

  const visible = list.filter((kb) => !deletedIds.includes(kb.id));
  visibleLists.set(list, { deletedIds, list: visible });
  return visible;
};

/**
 * One KB list surface (`all` / `private` / `public`) — backed by the
 * `knowledgeBaseList` replica, without the libraries the user just deleted.
 */
const getKnowledgeBaseList =
  (visibility?: KnowledgeBaseVisibility) =>
  (s: KnowledgeBaseStoreState): KnowledgeBaseItem[] | undefined => {
    const list = s.knowledgeBaseListMap[knowledgeBaseListKey(visibility)];
    return list && withoutDeleted(list, s.deletedKnowledgeBaseIds);
  };

/** Whether a list surface has been read (hydrated or fetched) at least once. */
const isKnowledgeBaseListInit =
  (visibility?: KnowledgeBaseVisibility) => (s: KnowledgeBaseStoreState) =>
    s.knowledgeBaseListMap[knowledgeBaseListKey(visibility)] !== undefined;

/** Agents' dedicated libraries; `undefined` until first read. */
const agentSpaceList = (s: KnowledgeBaseStoreState) => s.agentSpaceListMap[AGENT_SPACE_LIST_KEY];

export const knowledgeBaseSelectors = {
  activeKnowledgeBaseId,
  agentSpaceList,
  getKnowledgeBaseById,
  getKnowledgeBaseList,
  getKnowledgeBaseNameById,
  isAgentLibrary,
  isKnowledgeBaseDeleted,
  isKnowledgeBaseListInit,
};
