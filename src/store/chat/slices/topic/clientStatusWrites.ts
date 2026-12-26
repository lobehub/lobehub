import { CLIENT_TIMEOUT } from '@lobechat/utils/topicRunRecovery';

import { getCacheScope } from '@/libs/swr/useCacheScope';
import type { topicService } from '@/services/topic';

type Write = ReturnType<typeof topicService.updateTopic>;

/** A queued turn can start before the claim returns or before the topic is in the sidebar. */
export class ClientStatusWrites {
  readonly #claims = new Map<string, { id: string; owner: Promise<string | undefined> }>();
  #scope?: string;

  write(
    topicId: string,
    runId: string,
    starting: boolean,
    persist: (owner?: string) => Write,
  ): Write {
    const scope = getCacheScope();
    if (scope !== this.#scope) {
      this.#scope = scope;
      this.#claims.clear();
    }

    const prior = this.#claims.get(topicId);
    const write = prior
      ? prior.owner.then((owner) => (getCacheScope() === scope ? persist(owner) : []))
      : persist();
    if (starting) {
      // Retain only the accepted id until handoff or settlement, never the whole row.
      const owner = write.then(
        (rows) => rows?.[0]?.metadata?.clientRun?.id,
        () => undefined,
      );
      this.#claims.set(topicId, { id: runId, owner });
      void owner.then((id) => {
        if (id !== runId && this.#claims.get(topicId)?.owner === owner)
          this.#claims.delete(topicId);
      });
    } else if (prior?.id === runId) {
      const clear = () => {
        if (this.#claims.get(topicId) === prior) this.#claims.delete(topicId);
      };
      // A lost response may leave the old lease in the DB. Allow a guarded handoff until expiry.
      void write.then(clear, () => setTimeout(clear, CLIENT_TIMEOUT));
    }
    return write;
  }
}
