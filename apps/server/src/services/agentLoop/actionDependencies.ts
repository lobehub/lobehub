import { and, eq } from 'drizzle-orm';

import { agentLoopActions, agentLoopReceipts } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  type Proposal,
  ProposalSchema,
  ReceiptSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';

import type { StoredAction } from './actionState';
import { decode, fenced, invalid } from './state';

/** Dependency names are local to one model response. A provider can reuse a
 * call ID in a later response. It cannot refer to itself or another branch. */
export function validateGroup(proposals: Proposal[]) {
  const calls = new Set<string>(),
    actions = new Set<string>(),
    dispatches = new Set<string>();
  const first = proposals[0];
  if (!first) invalid();
  for (const p of proposals) {
    if (
      !p.call?.id ||
      p.attemptId !== first.attemptId ||
      p.runNo !== first.runNo ||
      calls.has(p.call.id) ||
      actions.has(p.actionId) ||
      dispatches.has(p.dispatchId)
    )
      invalid();
    const parents = p.call.dependsOn;
    if (new Set(parents).size !== parents.length || parents.some((id) => !calls.has(id))) invalid();
    calls.add(p.call.id);
    actions.add(p.actionId);
    dispatches.add(p.dispatchId);
  }
}

export function requireReceipts(
  proposal: Proposal,
  rows: Array<{ proposal: string; receipt: string | null; status: string }>,
) {
  const needed = new Set(proposal.call?.dependsOn);
  for (const row of rows) {
    if (row.status !== 'completed' || !row.receipt) continue;
    const parent = decode(ProposalSchema, row.proposal);
    if (
      !parent.call ||
      parent.attemptId !== proposal.attemptId ||
      parent.runNo !== proposal.runNo ||
      !needed.has(parent.call.id)
    )
      continue;
    const receipt = decode(ReceiptSchema, row.receipt);
    if (
      receipt.actionId !== parent.actionId ||
      receipt.dispatchId !== parent.dispatchId ||
      receipt.status !== 'completed'
    )
      fenced();
    needed.delete(parent.call.id);
  }
  if (needed.size) fenced();
}

// The same check protects a browser grant and a worker grant. A successful
// placeholder in conversation history is never proof of a dependency.
export async function checkParents(db: LobeChatDatabase, stored: StoredAction, proposal: Proposal) {
  if (!proposal.call?.dependsOn.length) return;
  const rows = await db
    .select({
      status: agentLoopActions.status,
      proposal: agentLoopActions.proposal,
      receipt: agentLoopReceipts.receipt,
    })
    .from(agentLoopActions)
    .innerJoin(agentLoopReceipts, eq(agentLoopReceipts.actionId, agentLoopActions.id))
    .where(
      and(
        eq(agentLoopActions.originTurn, stored.originTurn),
        eq(agentLoopActions.registrationId, stored.registrationId),
      ),
    );
  requireReceipts(proposal, rows);
}
