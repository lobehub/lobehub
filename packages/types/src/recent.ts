import type { TaskStatus } from './task';
import type { ChatTopicMetadata, ChatTopicStatus } from './topic';

export interface RecentItem {
  agentId?: string | null;
  description?: string | null;
  /** Whether a topic is pinned in its topic list. Set by the `sidebar` feed only. */
  favorite?: boolean | null;
  icon: string;
  id: string;
  lastAssistantMessage?: string | null;
  metadata?: ChatTopicMetadata;
  routePath: string;
  /** When a topic's current run started; only for a topic whose `topicStatus` is `running`. */
  runStartedAt?: Date | null;
  /**
   * Slug source for a task link — `tasks.name` only. `title` may fall back to
   * the instruction for display; a prompt body must never reach a URL.
   */
  slugTitle?: string | null;
  /** Task lifecycle status when `type === 'task'`; null for topic/document. */
  status: TaskStatus | null;
  taskIdentifier?: string | null;
  title: string;
  /** Status of a topic, as the topic lists show it. Set by the `sidebar` feed only. */
  topicStatus?: ChatTopicStatus | null;
  type: 'topic' | 'document' | 'task';
  updatedAt: Date;
  /** The member who owns this item — for author attribution in workspace team views. */
  userId?: string;
}
