import { REALTIME_USER_TOPICS } from '@lobechat/const';
import type { AgentRunBoardData } from '@lobechat/types';
import { useRef } from 'react';
import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import { RUN_LIVE_REFRESH_MS } from '@/libs/realtime/policy';
import {
  createReplicaSlice,
  createReplicaState,
  defineReplica,
  recordLens,
  type ReplicaState,
} from '@/libs/replica';
import { useCacheScope } from '@/libs/swr/useCacheScope';
import { type AgentRunBoardQuery, agentRunBoardService } from '@/services/agentRunBoard';
import { createDevtools } from '@/store/middleware/createDevtools';

export const TEAM_BOARD_POLL_INTERVAL = 15_000;

interface TeamBoardParams {
  query: AgentRunBoardQuery;
  scope: string;
}

export const teamBoardKey = ({ query, scope }: TeamBoardParams) =>
  [scope, query.windowHours, query.scope, query.agentId ?? '', query.userId ?? ''].join('\u0000');

const teamBoardResource = defineReplica<TeamBoardParams, AgentRunBoardData>({
  key: teamBoardKey,
  name: 'homeTeamBoard',
  storage: 'memory',
  version: 1,
});

export interface TeamBoardState {
  teamBoardMap: Record<string, AgentRunBoardData>;
  teamBoardReplica: ReplicaState<AgentRunBoardData>;
}

const initialState: TeamBoardState = {
  teamBoardMap: {},
  teamBoardReplica: createReplicaState(),
};

export const useTeamBoardStore = createWithEqualityFn<TeamBoardState>()(
  createDevtools('homeTeamBoard')(() => initialState),
  shallow,
);

const teamBoardSlice = createReplicaSlice(teamBoardResource, {
  actionPrefix: 'homeTeamBoard',
  fetcher: ({ query }) => agentRunBoardService.get(query),
  get: useTeamBoardStore.getState,
  live: {
    fallbackMs: TEAM_BOARD_POLL_INTERVAL,
    liveMs: RUN_LIVE_REFRESH_MS,
    topics: [
      { kind: 'user', topic: REALTIME_USER_TOPICS.runs },
      { kind: 'user', topic: REALTIME_USER_TOPICS.interventions },
    ],
  },
  set: useTeamBoardStore.setState,
  stateKey: 'teamBoardReplica',
  view: recordLens<TeamBoardState, AgentRunBoardData>('teamBoardMap'),
});

export const teamBoardSelectors = {
  data:
    (params: TeamBoardParams) =>
    (state: TeamBoardState): AgentRunBoardData | undefined =>
      state.teamBoardMap[teamBoardKey(params)],
};

export const useTeamBoardData = (query: AgentRunBoardQuery) => {
  const scope = useCacheScope();
  const params: TeamBoardParams = { query, scope };
  const sync = teamBoardSlice.useSync(params);
  const data = useTeamBoardStore(teamBoardSelectors.data(params));
  const previous = useRef<{ data: AgentRunBoardData; scope: string }>(undefined);
  if (data) previous.current = { data, scope };

  return {
    data: data ?? (previous.current?.scope === scope ? previous.current.data : undefined),
    error: sync.error,
    mutate: sync.revalidate,
  };
};
