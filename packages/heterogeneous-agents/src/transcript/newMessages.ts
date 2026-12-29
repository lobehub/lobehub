import type { HeteroSessionImportMessage, HeteroSessionImportPayload } from '@lobechat/types';

/** How far a session was uploaded: the last finished message of each chain. */
export interface SessionUploadPosition {
  /** clientId of the last uploaded message of the main conversation */
  main?: string;
  /** the same for each subagent thread, by the thread's clientId */
  threads?: Record<string, string>;
}

/**
 * Index of the first message that can still change, or the length when none can.
 *
 * The server never updates a message it already has, so one uploaded half-way stays
 * half-way. Only the running turn is open: a tool call without its result, or a
 * reply that has nothing but its reasoning yet.
 */
const openFrom = (messages: HeteroSessionImportMessage[]): number => {
  const turnStart = messages.findLastIndex((m) => m.role === 'user') + 1;
  const answered = new Set(messages.map((m) => m.toolCallId).filter(Boolean));
  const waiting = messages.findIndex(
    (m, index) => index >= turnStart && m.tools?.some((tool) => !answered.has(tool.id)),
  );
  if (waiting >= 0) return waiting;

  const last = messages.at(-1);
  const isBare = last?.role === 'assistant' && !last.content && !last.tools?.length;
  return isBare ? messages.length - 1 : messages.length;
};

const takeFromChain = (
  messages: HeteroSessionImportMessage[],
  uploaded: string | undefined,
  settled: boolean,
) => {
  const closed = openFrom(messages);
  // A position that is gone means the user rewound the session: send the whole
  // branch, the server leaves out what it has.
  const start = uploaded ? messages.findIndex((m) => m.clientId === uploaded) + 1 : 0;
  return {
    messages: messages.slice(start, settled ? undefined : Math.max(start, closed)),
    open: closed < messages.length,
    // Never past an open message, so its late result is still picked up.
    position: messages[closed - 1]?.clientId,
  };
};

/**
 * What a session has beyond `uploaded`.
 *
 * `settled` says nothing was written for a long time: the turn was abandoned, or it
 * waits for the user, so its unfinished end goes up as it is.
 */
export const takeNewMessages = (
  payload: HeteroSessionImportPayload,
  uploaded: SessionUploadPosition = {},
  settled = false,
): {
  /** something was held back, so the session has to be looked at again */
  open: boolean;
  /** undefined when there is nothing new */
  payload?: HeteroSessionImportPayload;
  position: SessionUploadPosition;
} => {
  const { messages, sourceEndAt, threads = [], ...base } = payload;
  const main = takeFromChain(messages, uploaded.main, settled);

  const positions: Record<string, string> = {};
  let open = main.open;
  const newThreads = threads.flatMap((thread) => {
    const chain = takeFromChain(thread.messages, uploaded.threads?.[thread.clientId], settled);
    open ||= chain.open;
    if (chain.position) positions[thread.clientId] = chain.position;
    return chain.messages.length > 0 ? { ...thread, messages: chain.messages } : [];
  });

  const position: SessionUploadPosition = {
    ...(main.position ? { main: main.position } : {}),
    ...(Object.keys(positions).length > 0 ? { threads: positions } : {}),
  };
  const held = open && !settled;
  if (main.messages.length === 0 && newThreads.length === 0) return { open: held, position };

  return {
    open: held,
    payload: {
      ...base,
      messages: main.messages,
      // The mark of a complete import, see `splitImportPayload`.
      ...(sourceEndAt && !held ? { sourceEndAt } : {}),
      ...(newThreads.length > 0 ? { threads: newThreads } : {}),
    },
    position,
  };
};
