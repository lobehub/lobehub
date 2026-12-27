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
): Promise<UIChatMessage[]> {
  const rows = await readRows(state);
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
  if (!root) return [];
  const said = new Set(rows.filter((row) => rootOf(row) === root).map(({ id }) => id));
  const history = await readRunHistory(rows, getRunIdentity(state), {
    loadTree,
    threadId: state.origin?.threadId,
  });
  return history.filter(({ id }) => said.has(id));
}
