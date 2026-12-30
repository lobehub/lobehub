/** What a stage may do with its output. A `TransformStreamDefaultController` satisfies it. */
export interface StageOutput<O = any> {
  enqueue: (chunk: O) => void;
}

/** One step of a chat stream, as a plain object that `new TransformStream(stage)` also accepts. */
export interface StreamStage<I = any, O = any> {
  flush?: (output: StageOutput<O>) => Promise<void> | void;
  start?: (output: StageOutput<O>) => Promise<void> | void;
  transform: (chunk: I, output: StageOutput<O>) => Promise<void> | void;
}

/**
 * Run several stages inside one `TransformStream`, with the output of chained `pipeThrough` calls.
 *
 * Every `pipeThrough` costs a reader, a writer and several promises per chunk, which was most of
 * the CPU time of a chat stream. Here a chunk passes from stage to stage by direct call. Order
 * still holds when a stage is async: its next chunk waits for the previous one.
 */
export const fuseStages = <I = any, O = any>(stages: StreamStage[]): TransformStream<I, O> => {
  /** The unfinished async work of each stage; unset while the stage is idle. */
  const pending: (Promise<void> | undefined)[] = stages.map(() => undefined);
  const outputs: StageOutput[] = [];

  const run = (index: number, chunk: unknown) => {
    const stage = stages[index];
    const previous = pending[index];
    const work = previous
      ? previous.then(() => stage.transform(chunk, outputs[index]))
      : stage.transform(chunk, outputs[index]);
    if (!work) return;

    pending[index] = work;
    // `settle` reports the failure, unless a later stage threw first and ended the stream.
    work.catch(() => {});
  };

  /** A stage can only emit to the next one, so waiting in order leaves nothing behind. */
  const settle = async () => {
    for (let index = 0; index < stages.length; index++) {
      await pending[index];
      pending[index] = undefined;
    }
  };

  return new TransformStream<I, O>({
    async flush() {
      for (const [index, stage] of stages.entries()) {
        await stage.flush?.(outputs[index]);
        await settle();
      }
    },
    async start(controller) {
      stages.forEach((_, index) => {
        outputs[index] =
          index === stages.length - 1
            ? { enqueue: (chunk) => controller.enqueue(chunk) }
            : { enqueue: (chunk) => run(index + 1, chunk) };
      });
      // Called in the same tick, as separate streams would: `onStart` fires on creation.
      await Promise.all(stages.map((stage, index) => stage.start?.(outputs[index])));
    },
    transform(chunk) {
      run(0, chunk);
      if (pending.some(Boolean)) return settle();
    },
  });
};
