import { messages, topics } from '@lobechat/database/schemas';
import { pickTrimmedString } from '@lobechat/utils';
import { and, inArray, sql } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';
import { buildWorkspaceWhere } from '@/database/utils/workspace';

import { acquireAgentSignalDailyBudget, describeBudgetDenial } from '../../../budget';
import { dispatchSkillManagementRun } from '../../../policies/analyzeIntent/actions/skillManagement';

/** Conversations or skills one request may name; each conversation is read in full. */
const MAX_REFS = 3;

export interface SkillCurationRequestDeps {
  agentId: string;
  db: LobeChatDatabase;
  /** The nightly review's source id; the run's receipts are keyed under it. */
  sourceId: string;
  userId: string;
  workspaceId?: string;
}

const toIds = (value: unknown) =>
  Array.isArray(value)
    ? [...new Set(value.flatMap((item) => pickTrimmedString(item) ?? []))].slice(0, MAX_REFS)
    : [];

/** Keeps only topics this agent worked in: the model copies ids, and the run reads them whole. */
const filterAgentTopics = async (
  { agentId, db, userId, workspaceId }: SkillCurationRequestDeps,
  topicIds: string[],
) => {
  if (topicIds.length === 0) return [];
  const rows = await db
    .selectDistinct({ id: topics.id })
    .from(messages)
    .innerJoin(topics, sql`${topics.id} = ${messages.topicId}`)
    .where(
      and(
        inArray(topics.id, topicIds),
        buildWorkspaceWhere({ userId, workspaceId }, topics),
        sql`COALESCE(${messages.agentId}, ${topics.agentId}) = ${agentId}`,
      ),
    );
  const known = new Set(rows.map((row) => row.id));

  return topicIds.filter((id) => known.has(id));
};

/**
 * Hands one skill change the nightly review asked for to the Skill Curator.
 *
 * Why: the review sees a digest of the night (titles, tool counts, errors). Skills written from
 * it came out as generic tool advice; the curator reads the conversations before it writes.
 *
 * Expects:
 * - At least one of the agent's own topics, or two skills to merge
 *
 * Returns:
 * - `requested` with the run's operation id, or a `skipped_*` status with the reason. The run's
 *   own writes carry the receipts
 */
export const requestSkillCuration = async (
  deps: SkillCurationRequestDeps,
  input: Record<string, unknown>,
) => {
  const job = pickTrimmedString(input.job);
  if (!job) return { status: 'skipped_unsupported', summary: 'Describe the job to curate.' };

  const skillDocumentIds = toIds(input.skillDocumentIds);
  const topicIds = await filterAgentTopics(deps, toIds(input.topicIds));
  if (topicIds.length === 0 && skillDocumentIds.length < 2) {
    return {
      status: 'skipped_unsupported',
      summary: 'Name at least one topic of this agent from the review context.',
    };
  }

  const budget = await acquireAgentSignalDailyBudget({
    kind: 'skill-curation',
    userId: deps.userId,
  });
  if (!budget.allowed) {
    return { status: 'skipped_unsupported', summary: describeBudgetDenial(budget) };
  }

  const requestKey = pickTrimmedString(input.idempotencyKey) ?? topicIds.join(',');
  const { operationId } = await dispatchSkillManagementRun({
    agentId: deps.agentId,
    db: deps.db,
    message: `The nightly review asked for this skill change. The user did not ask for this run and is not watching it.\n${job}`,
    reason: 'skill change found by the nightly review',
    ...(skillDocumentIds.length > 0 ? { skillDocumentIds } : {}),
    sourceId: `${deps.sourceId}:skill-curation:${requestKey}`,
    ...(topicIds.length > 0
      ? { sources: topicIds.map((topicId) => ({ topicId })), topicId: topicIds[0] }
      : {}),
    trigger: 'nightly-review',
    userId: deps.userId,
    ...(deps.workspaceId ? { workspaceId: deps.workspaceId } : {}),
  });

  return {
    operationId,
    status: 'requested',
    summary: 'The Skill Curator is reading the conversations and will write the skill itself.',
  };
};
