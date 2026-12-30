import type {
  ResourceCreatorAgent,
  ResourceCreatorFilter,
  ResourceCreators,
} from '@lobechat/types';

import type { CreatorColumn } from './CreatorCell';

export type CreatorOption = { filter: ResourceCreatorFilter; key: string } & (
  | { agent: ResourceCreatorAgent; kind: 'agent' }
  | { avatar?: string | null; kind: 'member'; name: string }
  | { kind: 'no-agent' }
);

const NO_AGENT_KEY = 'no-agent';

/** Whether a column narrows by member; every other column narrows by agent. */
const filtersMember = (column: CreatorColumn, isWorkspace: boolean) =>
  column === 'creator' && isWorkspace;

/** What a column's filter offers. "No agent" needs no answer from the server. */
export const getCreatorOptions = (
  creators: ResourceCreators | undefined,
  column: CreatorColumn,
  isWorkspace: boolean,
): CreatorOption[] => {
  if (filtersMember(column, isWorkspace))
    return (creators?.users ?? []).map((user) => ({
      avatar: user.avatar,
      filter: { creatorUserId: user.id },
      key: user.id,
      kind: 'member' as const,
      name: user.fullName || user.username || user.id.slice(0, 8),
    }));

  return [
    { filter: { creatorAgentId: null }, key: NO_AGENT_KEY, kind: 'no-agent' as const },
    ...(creators?.agents ?? []).map((agent) => ({
      agent,
      filter: { creatorAgentId: agent.id },
      key: agent.id,
      kind: 'agent' as const,
    })),
  ];
};

/** Key of the option a column is narrowed to; `undefined` when it shows everything. */
export const getSelectedOption = (
  { creatorAgentId, creatorUserId }: ResourceCreatorFilter,
  column: CreatorColumn,
  isWorkspace: boolean,
): string | undefined => {
  if (filtersMember(column, isWorkspace)) return creatorUserId;
  return creatorAgentId === null ? NO_AGENT_KEY : creatorAgentId;
};

/** The filter with one column's narrowing taken off; the other column keeps its own. */
export const clearColumnFilter = (
  { creatorAgentId, creatorUserId }: ResourceCreatorFilter,
  column: CreatorColumn,
  isWorkspace: boolean,
): ResourceCreatorFilter =>
  filtersMember(column, isWorkspace)
    ? creatorAgentId === undefined
      ? {}
      : { creatorAgentId }
    : creatorUserId === undefined
      ? {}
      : { creatorUserId };
