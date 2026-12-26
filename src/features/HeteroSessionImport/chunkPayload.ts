import type {
  HeteroSessionImportMessage,
  HeteroSessionImportPayload,
  HeteroSessionImportThread,
} from '@lobechat/types';

/**
 * Serverless request bodies are capped (Vercel answers 413 above ~4.5MB), and
 * one long transcript with tool outputs easily exceeds that. Stay well under it.
 */
export const IMPORT_CHUNK_MAX_BYTES = 3 * 1024 * 1024;

const sizeOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * Split one session payload into several that each fit the request limit.
 *
 * The server imports idempotently (messages dedupe on `clientId`, parents
 * resolve against rows already stored, new rows append after the stored tail),
 * so the chunks only have to be sent IN ORDER: main-chain messages first, then
 * each thread's messages.
 *
 * `sourceEndAt` rides on the LAST chunk only. It is the "this session is fully
 * imported up to here" fingerprint — stamping it on an earlier chunk would make
 * a half-imported session look up to date and it would never be re-synced.
 */
export const splitImportPayload = (
  payload: HeteroSessionImportPayload,
  maxBytes: number = IMPORT_CHUNK_MAX_BYTES,
): HeteroSessionImportPayload[] => {
  const { messages, threads, sourceEndAt, ...base } = payload;

  type Unit = { message: HeteroSessionImportMessage; thread?: HeteroSessionImportThread };
  const units: Unit[] = [
    ...messages.map((message) => ({ message })),
    ...(threads ?? []).flatMap((thread) => thread.messages.map((message) => ({ message, thread }))),
  ];

  const overhead = sizeOf({ ...base, messages: [], threads: [] });
  const withThreads = (batch: Unit[]) => {
    const byClientId = new Map<string, HeteroSessionImportThread>();
    for (const { message, thread } of batch) {
      if (!thread) continue;
      const entry = byClientId.get(thread.clientId) ?? { ...thread, messages: [] };
      entry.messages.push(message);
      byClientId.set(thread.clientId, entry);
    }
    return [...byClientId.values()];
  };

  const batches: Unit[][] = [];
  let current: Unit[] = [];
  let currentBytes = overhead;
  for (const unit of units) {
    // +1 for the array comma; a message over the limit still goes out alone
    const bytes = sizeOf(unit.message) + 1;
    if (current.length > 0 && currentBytes + bytes > maxBytes) {
      batches.push(current);
      current = [];
      currentBytes = overhead;
    }
    current.push(unit);
    currentBytes += bytes;
  }
  // an empty session still has to create its topic
  if (current.length > 0 || batches.length === 0) batches.push(current);

  return batches.map((batch, index) => {
    const chunkThreads = withThreads(batch);
    return {
      ...base,
      messages: batch.filter((unit) => !unit.thread).map((unit) => unit.message),
      ...(sourceEndAt && index === batches.length - 1 ? { sourceEndAt } : {}),
      ...(chunkThreads.length > 0 ? { threads: chunkThreads } : {}),
    };
  });
};
