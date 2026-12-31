import type { TopicQuerySortBy } from './topic';

export interface QueryTopicParams {
  agentId?: string | null;
  current?: number;
  /**
   * Scope an `agentId` query to the builder conversations that configured one
   * target — see `ChatTopicMetadata.editingGroupId`. Ignored without `agentId`.
   */
  editingAgentId?: string | null;
  editingGroupId?: string | null;
  /**
   * Exclude topics by status (e.g. ['completed'])
   */
  excludeStatuses?: string[];
  /**
   * Exclude topics by trigger types (e.g. ['cron'])
   * Ignored when includeTriggers is provided.
   */
  excludeTriggers?: string[];
  /**
   * Group ID to filter topics by
   */
  groupId?: string | null;
  /**
   * Include only topics whose trigger matches one of these values.
   * Takes precedence over excludeTriggers when provided.
   */
  includeTriggers?: string[];
  /**
   * Whether this is an inbox agent query.
   * When true, also includes legacy inbox topics (sessionId IS NULL AND groupId IS NULL AND agentId IS NULL)
   */
  isInbox?: boolean;
  /**
   * Only topics the caller created (`topics.userId`). Meaningful in a
   * workspace, where the list otherwise shows every member's topics.
   */
  onlyMine?: boolean;
  pageSize?: number;
  /**
   * Server-side ordering. Defaults to `updatedAt`. Use `status` to back the
   * sidebar "group by status" mode so high-priority topics stay on page one.
   */
  sortBy?: TopicQuerySortBy;
  /**
   * Include only topics matching the given trigger types (positive filter)
   */
  triggers?: string[];
  /**
   * When true, the response includes heavier card-detail fields
   * (`firstUserMessage`, `messageCount`, `description`, plus mock `cost` /
   * `tokenUsage`). Only the per-agent Topics management page opts in —
   * sidebar paths stay lean. `trigger` is returned either way.
   */
  withDetails?: boolean;
}
