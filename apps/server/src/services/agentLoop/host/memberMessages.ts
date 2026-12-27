import type { AgentState } from '@lobechat/agent-runtime';
import type { UIChatMessage } from '@lobechat/types';

import {
  getRunIdentity,
  readRunHistory,
  type ReadRunHistoryOptions,
} from '@/server/modules/AgentRuntime/runHistory';

interface SpokenMember {
  groupToolMessageId: string;
  /** The turn or run of the member that just ended. */
  operationId: string;
}

export interface Heard {
  messages: UIChatMessage[];
  /**
   * Set when they are the whole conversation, which takes the place of what the
   * supervisor has: the time before it was read.
   */
  wholeAt?: number;
}

/**
 * What the supervisor's next step in the previous engine reads once a member
 * has put the steps of the supervisor into a summary. Undefined while they are
 * still there.
 */
function summarized(
  rows: UIChatMessage[],
  groupToolMessageId: string,
  readHistory: () => Promise<UIChatMessage[]>,
) {
  const isGone =
    rows.some(({ role }) => role === 'compressedGroup') &&
    rows.every(({ id }) => id !== groupToolMessageId);
  return isGone ? readHistory() : undefined;
}

const historyOf =
  (rows: UIChatMessage[], state: AgentState, loadTree?: ReadRunHistoryOptions['loadTree']) => () =>
    readRunHistory(rows, getRunIdentity(state), { loadTree, threadId: state.origin?.threadId });

/** For an action with several members, whose result says what each of them answered. */
export async function heardFromGroup(
  readRows: (state: AgentState) => Promise<UIChatMessage[]>,
  state: AgentState,
  groupToolMessageId: string,
  loadTree?: ReadRunHistoryOptions['loadTree'],
): Promise<Heard | undefined> {
  const wholeAt = Date.now();
  const rows = await readRows(state);
  const messages = await summarized(rows, groupToolMessageId, historyOf(rows, state, loadTree));
  return messages && { messages, wholeAt };
}

/**
 * What a member of the group added to the conversation of its supervisor, the
 * way the supervisor's next step in the previous engine reads it. That is more
 * than one message when the member used tools or waited for an approval, and
 * nothing when the interface shows its answer inside of the group action, which
 * no model reads.
 */
export async function memberMessages(
  readRows: (state: AgentState) => Promise<UIChatMessage[]>,
  /** Of the supervisor. */
  state: AgentState,
  { groupToolMessageId, operationId }: SpokenMember,
  loadTree?: ReadRunHistoryOptions['loadTree'],
): Promise<Heard> {
  const wholeAt = Date.now();
  const rows = await readRows(state);
  const readHistory = historyOf(rows, state, loadTree);
  const whole = await summarized(rows, groupToolMessageId, readHistory);
  if (whole) return { messages: whole, wholeAt };
  const byId = new Map(rows.map((row) => [row.id, row]));
  const supervisorId = byId.get(groupToolMessageId)?.parentId;
  /** The first message under the supervisor's on the way up from this one. */
  const rootOf = (row: UIChatMessage) => {
    const seen = new Set<string>();
    let at: UIChatMessage | undefined = row;
    while (at && !seen.has(at.id)) {
      if (at.parentId === supervisorId || at.parentId === groupToolMessageId) return at.id;
      seen.add(at.id);
      at = at.parentId ? byId.get(at.parentId) : undefined;
    }
  };
  const answers = rows.filter(
    ({ metadata, role }) => role === 'assistant' && metadata?.operationId === operationId,
  );
  const root = answers.map(rootOf).find((id) => id !== undefined);
  if (!root) return { messages: [] };
  const said = new Set(rows.filter((row) => rootOf(row) === root).map(({ id }) => id));
  const history = await readHistory();
  return { messages: history.filter(({ id }) => said.has(id)) };
}
