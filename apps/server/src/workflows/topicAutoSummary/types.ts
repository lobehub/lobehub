export interface TopicAutoSummaryCursor {
  id: string;
  imported?: boolean;
  lastMessageUpdatedAt: string;
}

/** Explicit operator controls. Omitted values use conservative production defaults. */
export interface DispatchTopicAutoSummaryPayload {
  cursor?: TopicAutoSummaryCursor;
  dryRun?: boolean;
  force?: boolean;
  idleMinutes?: number;
  lookbackHours?: number;
  maxTopics?: number;
  pageSize?: number;
  /** Set by the dispatch for its next page: payers whose summary model keeps failing. */
  pausedPayers?: string[];
  /** Set by the dispatch for its next page: payers this run already found without budget. */
  payersWithoutBudget?: string[];
  processed?: number;
  /** Set by the dispatch for its next page: topics this run skipped so far for a paused payer. */
  skippedPaused?: number;
  /** Set by the dispatch for its next page: topics this run skipped so far for lack of budget. */
  skippedWithoutBudget?: number;
}

export interface ExecuteTopicAutoSummaryPayload {
  force?: boolean;
  topicId: string;
  userId: string;
  workspaceId?: string;
}
