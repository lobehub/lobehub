import { LOADING_FLAT } from '@lobechat/const';

import { buildHelperMaps } from './indexing';
import { parse, prepareMessages } from './parse';
import type { FlatMessage, HelperMaps, Message } from './types';
import { toTime } from './utils/timestamp';

/** Which part of the conversation belongs to a run. */
export interface RunPosition {
  /**
   * Set for a group member's run: when that run started. Members of one round
   * answer side by side, and each works from what was there when it started, so
   * another member's turn counts only if it was over by then.
   */
  memberSince?: Date | number | string;
  /**
   * Parent of every row of the topic, compressed ones included. Compaction hides
   * the branch point and the run's side of it, which leaves another branch's rows
   * without a visible parent, so the reader takes them for a start of their own.
   * Only needed when {@link hasDetachedBranch} says so.
   */
  parentIds?: ReadonlyMap<string, string | null>;
  /**
   * The rows the run is made of: the steps it wrote and the messages that joined
   * it. Tool results come with their step and need no mention. The newest one is
   * where the run stands. Empty while the run has written nothing; it then reads
   * the displayed conversation, a member without the members still running.
   */
  rowIds: readonly string[];
  /** Same as `ParseOptions.threadId`. */
  threadId?: string | null;
}

interface RunPath {
  /** The newest row of the run. */
  leafId: string;
  threadId?: string | null;
}

const isGroupMemberRow = (message: Message | undefined): boolean =>
  message?.role === 'assistant' && message.metadata?.orchestrationRole === 'member';

const indexRows = (messages: Message[], threadId?: string | null) => {
  const maps = buildHelperMaps(prepareMessages(messages), undefined, threadId);
  const parentOf = new Map<string, string | null>();
  for (const [parentId, childIds] of maps.childrenMap)
    for (const childId of childIds) parentOf.set(childId, parentId);
  return { ...maps, parentOf };
};

type RowIndex = ReturnType<typeof indexRows>;

/** Rows from `id` up to the root, following the parents the reader follows. */
const ancestorsOf = (id: string, parentOf: Map<string, string | null>): string[] => {
  const path: string[] = [];
  const seen = new Set<string>();
  let current: string | null | undefined = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    path.push(current);
    current = parentOf.get(current);
  }
  return path;
};

const subtreeIds = (id: string, childrenMap: HelperMaps['childrenMap']): Set<string> => {
  const ids = new Set<string>();
  const pending = [id];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (ids.has(current)) continue;
    ids.add(current);
    pending.push(...(childrenMap.get(current) ?? []));
  }
  return ids;
};

/** The assistant step a member answers: members hang off it, or off one of its tool results. */
const hostStepId = (parentId: string | null | undefined, maps: RowIndex): string | undefined => {
  if (!parentId) return;
  const isResult = maps.messageMap.get(parentId)?.role === 'tool';
  return (isResult && maps.parentOf.get(parentId)) || parentId;
};

/** The supervisor step the member run at the end of `path` answers, if any. */
const ownHostStepId = (path: string[], maps: RowIndex): string | undefined => {
  const ownAgentId = maps.messageMap.get(path[0])?.agentId;
  // The member's turn starts at its topmost row below the supervisor's.
  let headId: string | undefined;
  for (const id of path) {
    const row = maps.messageMap.get(id)!;
    if (row.role === 'user' || (row.role === 'assistant' && row.agentId !== ownAgentId)) break;
    if (isGroupMemberRow(row)) headId = id;
  }
  return headId && hostStepId(maps.parentOf.get(headId), maps);
};

/**
 * Whether another member's turn was over when this member started.
 *
 * A row created since then proves it was still running. Within the same round
 * that is not enough: a member started moments earlier may have written nothing
 * yet, or only its first steps, so there the turn also has to end on an answer
 * nobody has written to since.
 */
const wasOverBy = (turn: Message[], since: number, sameRound: boolean): boolean => {
  if (turn.some((row) => toTime(row.createdAt) > since)) return false;
  if (!sameRound) return true;

  if (turn.some((row) => toTime(row.updatedAt) > since)) return false;
  const last = turn.reduce((newest, row) =>
    toTime(row.createdAt) >= toTime(newest.createdAt) ? row : newest,
  );
  const hasAnswer = !!last.content?.trim() && last.content !== LOADING_FLAT;
  return last.role === 'assistant' && hasAnswer && !last.tools?.length;
};

/**
 * Whether `message` is another version of the conversation rather than a part of
 * the same one. Members answer beside each other, and callbacks and wake-ups are
 * later steps of the run they hang off.
 */
const isAlternative = (message: Message | undefined): boolean =>
  message?.role === 'user' ||
  (message?.role === 'assistant' && !isGroupMemberRow(message) && !message.metadata?.signal);

/**
 * The rows the flat list carries as part of the conversation. A council block is
 * for display only: nothing in it reaches the model.
 */
const conversationIds = (flatList: FlatMessage[]): Set<string> => {
  const ids = new Set<string>();
  for (const node of flatList) {
    ids.add(node.id);
    for (const child of node.children ?? []) if (!child.council) ids.add(child.id);
    for (const { callbacks } of node.signalCallbacks ?? [])
      for (const callback of callbacks) ids.add(callback.id);
  }
  return ids;
};

const patchMetadata = (
  messages: Message[],
  ids: Set<string>,
  keys: ('activeBranchIndex' | 'agentCouncil' | 'compare')[],
): Message[] =>
  messages.map((message) => {
    if (!ids.has(message.id) || !message.metadata) return message;
    const metadata = { ...message.metadata } as Record<string, unknown>;
    for (const key of keys) delete metadata[key];
    return { ...message, metadata } as Message;
  });

/**
 * Leave out the members that were still running when this member started. It goes
 * by the clock where the run's own rows are hidden or not written yet.
 */
const withoutRunningMembers = (
  messages: Message[],
  {
    leafId,
    memberSince,
    threadId,
  }: Partial<RunPath> & { memberSince: NonNullable<RunPosition['memberSince']> },
): Message[] => {
  const maps = indexRows(messages, threadId);
  const path = leafId ? ancestorsOf(leafId, maps.parentOf) : [];
  const onPath = new Set(path);
  const ownHostId = leafId && ownHostStepId(path, maps);
  const since = toTime(memberSince);
  const hostOf = ({ id }: Message) => hostStepId(maps.parentOf.get(id), maps);

  const others = messages.filter((message) => isGroupMemberRow(message) && !onPath.has(message.id));
  // Without its own place in the tree, the latest round it could have seen is its round.
  const latest = others
    .filter(({ createdAt }) => toTime(createdAt) <= since)
    .reduce<Message | undefined>(
      (newest, row) =>
        !newest || toTime(row.createdAt) >= toTime(newest.createdAt) ? row : newest,
      undefined,
    );
  const roundHostId = ownHostId || (latest && hostOf(latest));

  const hidden = new Set<string>();
  for (const message of others) {
    if (hidden.has(message.id)) continue;
    const turnIds = subtreeIds(message.id, maps.childrenMap);
    const turn = [...turnIds].flatMap((id) => maps.messageMap.get(id) ?? []);
    const sameRound = !!roundHostId && hostOf(message) === roundHostId;
    if (!wasOverBy(turn, since, sameRound)) for (const id of turnIds) hidden.add(id);
  }

  // The reader folds a council into a block that only the UI shows. A member
  // reads its own turn as the plain steps they are.
  const ownCouncilToolIds = new Set(
    (ownHostId ? (maps.childrenMap.get(ownHostId) ?? []) : []).filter(
      (id) => maps.messageMap.get(id)?.metadata?.agentCouncil,
    ),
  );
  if (hidden.size === 0 && ownCouncilToolIds.size === 0) return messages;

  return patchMetadata(
    messages.filter((message) => !hidden.has(message.id)),
    ownCouncilToolIds,
    ['agentCouncil'],
  );
};

/**
 * Drop what competes with the path to the leaf, or swallows it. `strict` also
 * drops the members and background turns beside it, for a tree in which even they
 * hide the path.
 */
const withoutOtherBranches = (
  messages: Message[],
  { leafId, threadId }: RunPath,
  strict: boolean,
): Message[] => {
  const { childrenMap, messageMap, parentOf } = indexRows(messages, threadId);
  const path = ancestorsOf(leafId, parentOf);
  const onPath = new Set(path);

  const dropped = new Set<string>();
  const patched = new Set(path);
  for (const id of path.slice(1)) {
    const childIds = childrenMap.get(id) ?? [];
    const resultIds =
      messageMap.get(id)?.role === 'assistant'
        ? childIds.filter((childId) => messageMap.get(childId)?.role === 'tool')
        : [];
    for (const resultId of resultIds) patched.add(resultId);
    // A council's members are for display only: the model has their answers from
    // the tool result. Leaving them out is what lets the steps after it through.
    const isCouncil = [id, ...resultIds].some(
      (toolId) => messageMap.get(toolId)?.metadata?.agentCouncil,
    );

    // A step's continuation hangs off the assistant or off one of its results.
    const siblings = [
      ...childIds,
      ...resultIds.flatMap((resultId) => childrenMap.get(resultId) ?? []),
    ];
    for (const siblingId of siblings) {
      const sibling = messageMap.get(siblingId);
      if (onPath.has(siblingId) || sibling?.role === 'tool') continue;
      if (!strict && !isCouncil && !isAlternative(sibling)) continue;
      for (const branchId of subtreeIds(siblingId, childrenMap)) dropped.add(branchId);
    }
  }

  // With one version left, a selection made among all of them means nothing.
  return patchMetadata(
    messages.filter((message) => !dropped.has(message.id)),
    patched,
    ['activeBranchIndex', 'agentCouncil', 'compare'],
  );
};

/**
 * Put a message that joined the run right after the step it joined at. It is
 * stored where the user was looking, possibly on another branch, and the run goes
 * on below it, so following the stored parent would trade the run's earlier steps
 * for that branch.
 */
const withJoinedMessages = (messages: Message[], ownIds: ReadonlySet<string>): Message[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const parentOf = new Map(messages.map(({ id, parentId }) => [id, parentId ?? null]));
  const own = messages.filter((message) => ownIds.has(message.id));

  return messages.map((message) => {
    if (message.role !== 'user' || !ownIds.has(message.id)) return message;
    const joinedAt = toTime(message.createdAt);
    const previous = own
      .filter(({ createdAt }) => toTime(createdAt) <= joinedAt)
      // The step it led to can carry the same timestamp.
      .filter(({ id }) => !ancestorsOf(id, parentOf).includes(message.id))
      .reduce<Message | undefined>(
        (newest, row) =>
          !newest || toTime(row.createdAt) >= toTime(newest.createdAt) ? row : newest,
        undefined,
      );
    const parent = message.parentId ? byId.get(message.parentId) : undefined;
    const hostId = parent?.role === 'tool' ? parent.parentId : parent?.id;
    return !previous || hostId === previous.id ? message : { ...message, parentId: previous.id };
  });
};

/** Candidates for {@link withoutDetachedBranches}: the run agent's answers beside its visible path. */
const answersBesideRun = (
  messages: Message[],
  { leafId, threadId }: RunPath,
  ownIds: ReadonlySet<string>,
): Message[] => {
  const { messageMap, parentOf } = indexRows(messages, threadId);
  const onPath = new Set(ancestorsOf(leafId, parentOf));
  const agentId = messageMap.get(leafId)?.agentId;
  return messages.filter(
    (message) =>
      message.role === 'assistant' &&
      message.agentId === agentId &&
      isAlternative(message) &&
      !onPath.has(message.id) &&
      !ownIds.has(message.id),
  );
};

/** Drop answers that replaced, or were replaced by, a now compressed part of the run's branch. */
const withoutDetachedBranches = (
  messages: Message[],
  run: RunPath,
  ownIds: ReadonlySet<string>,
  parentIds: ReadonlyMap<string, string | null>,
): Message[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const parentOf = new Map(parentIds);
  for (const { id, parentId } of messages) if (parentId) parentOf.set(id, parentId);
  const path = ancestorsOf(run.leafId, parentOf);
  const onPath = new Set(path);
  const nextOnPath = new Map(path.slice(1).map((id, index) => [id, path[index]]));

  const { childrenMap } = indexRows(messages, run.threadId);
  const dropped = new Set<string>();
  for (const { id } of answersBesideRun(messages, run, ownIds)) {
    const next = nextOnPath.get(parentOf.get(id) ?? '');
    // A visible fork is the user's selection to make and is settled by the reader.
    if (onPath.has(id) || !next || byId.has(next)) continue;
    for (const branchId of subtreeIds(id, childrenMap)) dropped.add(branchId);
  }
  return dropped.size > 0 ? messages.filter((message) => !dropped.has(message.id)) : messages;
};

const findLeaf = (messages: Message[], ownIds: ReadonlySet<string>): Message | undefined => {
  let leaf: Message | undefined;
  for (const message of messages)
    if (ownIds.has(message.id) && (!leaf || toTime(message.createdAt) >= toTime(leaf.createdAt)))
      leaf = message;
  return leaf;
};

/** Whether telling the branches apart takes {@link RunPosition.parentIds}. */
export const hasDetachedBranch = (
  messages: Message[],
  { rowIds, threadId }: Pick<RunPosition, 'rowIds' | 'threadId'>,
): boolean => {
  if (!messages.some((message) => message.role === 'compressedGroup')) return false;
  const ownIds = new Set(rowIds);
  const leaf = findLeaf(messages, ownIds);
  return !!leaf && answersBesideRun(messages, { leafId: leaf.id, threadId }, ownIds).length > 0;
};

/**
 * The conversation as a run has to read it.
 *
 * `parse()` answers "what does the UI show": at every branch point it follows the
 * selection the user made, and it folds members that answer together into one
 * council. A run must not depend on either. It reads the branch it is writing,
 * with all of its own steps, whatever the user looks at meanwhile.
 *
 * When the displayed conversation already contains the run, that conversation is
 * returned as it is, so a run nobody branched away from reads exactly what
 * `parse()` gives. Otherwise the branches competing with the run's own are left
 * out before parsing.
 *
 * `messages` are the stored rows that remain, for callers that need rows.
 */
export const parseRunHistory = (
  messages: Message[],
  { memberSince, parentIds, rowIds, threadId }: RunPosition,
): { flatList: FlatMessage[]; messages: Message[] } => {
  const read = (rows: Message[]) => {
    const remaining = new Set(rows.map((message) => message.id));
    return {
      flatList: parse(rows, undefined, { threadId }).flatList,
      messages:
        remaining.size < messages.length
          ? messages.filter((message) => remaining.has(message.id))
          : messages,
    };
  };

  const ownIds = new Set(rowIds);
  const leaf = findLeaf(messages, ownIds);
  let rows =
    memberSince === undefined
      ? messages
      : withoutRunningMembers(messages, { leafId: leaf?.id, memberSince, threadId });
  if (!leaf) return read(rows);

  const run: RunPath = { leafId: leaf.id, threadId };
  if (parentIds) rows = withoutDetachedBranches(rows, run, ownIds, parentIds);

  // Rows the run left behind beside its path, such as a placeholder it never
  // used, are not part of what it reads.
  const joined = withJoinedMessages(rows, ownIds);
  const ownPathIds = ancestorsOf(leaf.id, indexRows(joined, threadId).parentOf).filter((id) =>
    ownIds.has(id),
  );
  const isWhole = ({ flatList }: { flatList: FlatMessage[] }) => {
    const ids = conversationIds(flatList);
    return ownPathIds.every((id) => ids.has(id));
  };

  const displayed = read(rows);
  if (isWhole(displayed)) return displayed;

  const ownBranch = read(withoutOtherBranches(joined, run, false));
  if (isWhole(ownBranch)) return ownBranch;

  return read(withoutOtherBranches(joined, run, true));
};
