import { isSkillRegistryId } from '@lobechat/const';

import { revalidateReplica } from '@/libs/replica';
import { invalidateDocumentMutation } from '@/services/document/invalidation';
import {
  agentOwnedSkillDetailResource,
  agentOwnedSkillKey,
  agentOwnedSkillListResource,
  type AgentOwnedSkillParams,
} from '@/store/agentOwnedSkill/projection';

import type { AgentSignalReceiptView } from './projection';

/** Receipt statuses whose write actually landed. */
const LANDED_STATUSES = new Set<AgentSignalReceiptView['status']>([
  'applied',
  'completed',
  'updated',
]);

export interface ReceiptSkillChanges {
  /** Agents whose skills (registry or document-backed) a new receipt changed. */
  agentIds: string[];
  /** Registry skills a new receipt changed, whose open detail must re-read. */
  registrySkills: AgentOwnedSkillParams[];
}

const getRegistrySkillId = (receipt: AgentSignalReceiptView): string | undefined => {
  if (receipt.metadata?.skillId) return receipt.metadata.skillId;
  const target = receipt.target;
  if (target?.type !== 'skill') return;
  const id = target.documentId ?? target.id;
  return id && isSkillRegistryId(id) ? id : undefined;
};

/**
 * The skill changes that receipts arriving now report: Agent Signal runs on the
 * server, so a skill it created, converted from a document or refined reaches
 * this client only through its receipt. Receipts already on screen are skipped.
 */
export const findReceiptSkillChanges = (
  previous: AgentSignalReceiptView[],
  next: AgentSignalReceiptView[],
): ReceiptSkillChanges => {
  const seen = new Set(previous.map((receipt) => receipt.id));
  const agentIds = new Set<string>();
  const registrySkills = new Map<string, AgentOwnedSkillParams>();

  for (const receipt of next) {
    if (seen.has(receipt.id)) continue;
    if (receipt.kind !== 'skill' && receipt.target?.type !== 'skill') continue;
    if (!LANDED_STATUSES.has(receipt.status)) continue;

    agentIds.add(receipt.agentId);
    const skillId = getRegistrySkillId(receipt);
    if (skillId) {
      const params = { agentId: receipt.agentId, skillId };
      registrySkills.set(agentOwnedSkillKey(params), params);
    }
  }

  return { agentIds: [...agentIds], registrySkills: [...registrySkills.values()] };
};

/**
 * Re-reads what new skill receipts changed: the agent's own skills (the skills
 * tab, `/` and `@`), its document tree and document skills (a conversion moves
 * the source document to the recycle bin), and an open registry skill's detail.
 */
export const syncReceiptSkillChanges = async (
  previous: AgentSignalReceiptView[],
  next: AgentSignalReceiptView[],
): Promise<void> => {
  const { agentIds, registrySkills } = findReceiptSkillChanges(previous, next);
  if (agentIds.length === 0) return;

  const results = await Promise.allSettled([
    ...agentIds.flatMap((agentId) => [
      revalidateReplica(agentOwnedSkillListResource, agentId),
      invalidateDocumentMutation({ agentId, cause: 'agent-document' }),
    ]),
    ...registrySkills.map((params) =>
      revalidateReplica(agentOwnedSkillDetailResource, agentOwnedSkillKey(params)),
    ),
  ]);

  for (const result of results) {
    if (result.status === 'rejected') {
      console.error('[AgentSignal] Failed to refresh skills after a receipt:', result.reason);
    }
  }
};
