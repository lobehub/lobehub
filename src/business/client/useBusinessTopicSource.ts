import type { ReactNode } from 'react';

import type {
  SortBy,
  StatusFilter,
  TimeRangeFilter,
  TriggerFilter,
} from '@/features/AgentTopicManager/types';

export interface BusinessTopicSourceParams {
  agentId: string | undefined;
  /** Whether Channels are on for the user. */
  channelsEnabled: boolean;
  /** Whether a filter that only describes the agent's own topics (project, bot) is applied. */
  ownTopicsOnly: boolean;
  search: string;
  sortBy: SortBy;
  status: StatusFilter;
  timeRange: TimeRangeFilter;
  triggers: TriggerFilter[];
}

export interface BusinessTopicSource {
  /** The section listing the conversations under the current filters. */
  content: ReactNode;
  /** How many conversations a status tab would show under the other filters. */
  countByStatus: (status: StatusFilter) => number;
  error: unknown;
  loading: boolean;
  retry: () => void;
  visibleCount: number;
}

const EMPTY: BusinessTopicSource = {
  content: null,
  countByStatus: () => 0,
  error: undefined,
  loading: false,
  retry: () => {},
  visibleCount: 0,
};

/**
 * Business slot: conversations a deployment lists on the Topics page above the agent's own topics.
 * The open-source build adds none.
 */
export const useBusinessTopicSource = (_params: BusinessTopicSourceParams): BusinessTopicSource =>
  EMPTY;
