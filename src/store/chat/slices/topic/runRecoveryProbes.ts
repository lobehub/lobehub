import { type ChatTopic } from '@lobechat/types';
import {
  hasLiveTaskCallbackReservation,
  topicRunRecoveryAt,
} from '@lobechat/utils/topicRunRecovery';

const NULL_RETRY_DELAY = 10 * 60_000;
type Topic = Pick<ChatTopic, 'channelRun' | 'id' | 'metadata' | 'status' | 'updatedAt' | 'userId'>;

// A heartbeat renews the same run without changing updatedAt.
const version = (topic: Topic) =>
  JSON.stringify([
    topic.id,
    new Date(topic.updatedAt).getTime(),
    topic.metadata?.clientRun?.id,
    topic.metadata?.runningOperation?.operationId,
  ]);

export class RunRecoveryProbes {
  #scope?: string;
  readonly #retryAt = new Map<string, number>();

  defer(topic: Topic) {
    // A null response may mean another tab is still heartbeating. Retry
    // eventually even if this tab never receives another topic update.
    this.#retryAt.set(version(topic), Date.now() + NULL_RETRY_DELAY);
  }

  select(scope: string, queried: Topic[], loaded: Topic[] = [], userId?: string) {
    const now = Date.now();
    if (this.#scope !== scope) {
      this.#scope = scope;
      this.#retryAt.clear();
    }
    for (const [key, until] of this.#retryAt) {
      if (until <= now) this.#retryAt.delete(key);
    }

    const candidates = new Map<string, Topic>();
    const skip = new Set<string>();
    for (const topic of [...loaded, ...queried]) {
      const { id, metadata, status, updatedAt } = topic;
      if (status !== 'running') continue;
      const deadline = topicRunRecoveryAt(metadata, new Date(updatedAt).getTime());
      const key = version(topic);
      if (
        // A guest's Channel run can carry the viewer's user id but is read-only.
        topic.channelRun?.forGuest ||
        (userId && topic.userId && topic.userId !== userId) ||
        metadata?.scheduledRun ||
        hasLiveTaskCallbackReservation(metadata, now) ||
        !Number.isFinite(deadline) ||
        now < deadline ||
        this.#retryAt.has(key)
      ) {
        // An older sidebar copy must not override a fresh lease from the scan.
        if (metadata?.clientRun && Number.isFinite(deadline) && now < deadline) {
          this.#retryAt.set(key, Math.max(deadline, this.#retryAt.get(key) ?? 0));
        }
        skip.add(id);
        candidates.delete(id);
      } else if (!skip.has(id)) {
        candidates.set(id, topic);
      }
    }
    return candidates.values();
  }
}
