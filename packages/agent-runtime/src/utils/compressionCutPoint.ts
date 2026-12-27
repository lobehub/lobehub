import { countContextTokens } from '@lobechat/context-engine';
import type { UIChatMessage } from '@lobechat/types';

/**
 * Mark every index a compression cut may not land on.
 *
 * A cut at index `i` compresses `rows[0..i)` and keeps `rows[i..]`. It must not
 * start the kept tail with a `tool` result, nor separate an `assistant`
 * carrying `tools` from any of its results: the provider rejects a tool result
 * whose call was summarized away, and a call whose result was summarized away
 * leaves the model re-running it. A provider can reuse a `tool_call_id` across
 * turns, so a result is held to the earliest of its `parentId` row and the
 * nearest earlier call with its id: blocking extra cuts is safe, splitting a
 * call from its result is not.
 */
const markBlockedCuts = (rows: UIChatMessage[]): boolean[] => {
  const blocked = Array.from({ length: rows.length }, () => false);
  const indexById = new Map<string, number>();
  const callOwnerIndexes = new Map<string, number[]>();

  rows.forEach((row, index) => {
    if (row.id) indexById.set(row.id, index);
    if (row.role !== 'assistant' || !Array.isArray(row.tools)) return;
    for (const tool of row.tools) {
      if (!tool?.id) continue;
      const owners = callOwnerIndexes.get(tool.id) ?? [];
      owners.push(index);
      callOwnerIndexes.set(tool.id, owners);
    }
  });

  rows.forEach((row, index) => {
    if (row.role !== 'tool') return;
    blocked[index] = true;

    const byCallId = row.tool_call_id
      ? callOwnerIndexes.get(row.tool_call_id)?.findLast((owner) => owner < index)
      : undefined;
    const byParent = row.parentId ? indexById.get(row.parentId) : undefined;
    const candidates = [byCallId, byParent].filter(
      (owner): owner is number => owner !== undefined && owner < index,
    );
    if (candidates.length === 0) return;
    const owner = Math.min(...candidates);

    for (let cut = owner + 1; cut <= index; cut++) blocked[cut] = true;
  });

  return blocked;
};

/**
 * Find where `compress_context` splits history into a summarized prefix and a
 * verbatim recent tail (Pi's `cutPoint` + `keepRecentTokens`).
 *
 * Walks back from the newest row, accumulating raw tokens, and returns the
 * earliest safe step boundary whose tail still fits in `keepRecentTokens`. A
 * step boundary is the start of a `user` turn or of an `assistant` step, never
 * between an `assistant(tools)` call and its `tool` results (see
 * {@link markBlockedCuts}), so a long single-turn agent run can keep its latest
 * steps instead of only the user message that started it.
 *
 * Returns `rows.length` (keep nothing; compress everything) when the budget is
 * zero or even the newest step alone exceeds it: keeping an oversized step
 * verbatim would leave the context as large as before compressing.
 *
 * @param rows - Persisted conversation rows (no `compressedGroup` nodes), oldest first.
 * @param keepRecentTokens - Raw-token budget of the kept tail.
 * @returns The index of the first kept row.
 */
export const findCompressionCutIndex = (
  rows: UIChatMessage[],
  keepRecentTokens: number,
): number => {
  if (keepRecentTokens <= 0 || rows.length === 0) return rows.length;

  const { messages: breakdowns } = countContextTokens({
    messages: rows,
    options: { driftMultiplier: 1 },
  });
  const blocked = markBlockedCuts(rows);

  let keptTokens = 0;
  let cutIndex = rows.length;
  for (let index = rows.length - 1; index >= 0; index--) {
    keptTokens += breakdowns[index]?.total ?? 0;
    if (keptTokens > keepRecentTokens) break;
    if (!blocked[index]) cutIndex = index;
  }

  return cutIndex;
};
