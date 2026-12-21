import type { topicService } from '@/services/topic';

type Write = ReturnType<typeof topicService.updateTopic>;

/** Serialize claims per topic, including a queued turn that starts before the first claim returns. */
export class ClientStatusWrites {
  #starts = new Map<string, Write>();

  write(topicId: string, starting: boolean, persist: (owner?: string) => Write): Write {
    const pending = this.#starts.get(topicId);
    const write = pending
      ? pending.then(
          (rows) => persist(rows?.[0]?.metadata?.clientRun?.id),
          () => persist(),
        )
      : persist();
    if (starting) {
      this.#starts.set(topicId, write);
      const clear = () => {
        if (this.#starts.get(topicId) === write) this.#starts.delete(topicId);
      };
      void write.then(clear, clear);
    }
    return write;
  }
}
