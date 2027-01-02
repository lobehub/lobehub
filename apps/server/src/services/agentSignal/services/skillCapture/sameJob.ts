import {
  DEFAULT_CHANNEL_ROUTING_MODEL,
  DEFAULT_CHANNEL_ROUTING_PROVIDER,
} from '@lobechat/business-const';
import { TRACING_SCENARIOS } from '@lobechat/const';
import { messages, topics } from '@lobechat/database/schemas';
import {
  chainSelfEvolutionSameJobDecision,
  SELF_EVOLUTION_SAME_JOB_PROMPT_VERSION,
  type SelfEvolutionJobBrief,
} from '@lobechat/prompts';
import { RequestTrigger } from '@lobechat/types';
import debug from 'debug';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { AiGenerationService } from '@/server/services/aiGeneration';

import type { TopicWorkflow } from './workflow';

const log = debug('lobe-server:agent-signal:skill-capture');

/**
 * Lowest probability that counts as "the same job". Set for precision: at 0.6 the labelled pairs
 * had no false match, and a missed repeat is offered again after the next conversation.
 */
export const SAME_JOB_MIN_PROBABILITY = 0.6;

/** Opening user messages read per topic: the first may be only an image or a mention. */
const OPENING_MESSAGES = 3;
const MAX_REQUEST_CHARS = 300;
const MAX_JOB_TOOLS = 8;

/** Verdicts are reused for this long: a topic is asked about again after every reply. */
const VERDICT_TTL_MS = 10 * 60_000;
const VERDICT_CACHE_MAX_ENTRIES = 2000;
const verdictCache = new Map<string, { expiresAt: number; matches: string[] }>();

/** Clears the per-process verdict cache. Tests only. */
export const resetSameJobVerdictCache = () => verdictCache.clear();

/** What the user typed, without the envelope a bot channel wraps around it. */
const toRequestText = (contents: (string | null)[]) =>
  contents
    .map((content) =>
      (content ?? '')
        .replaceAll(/<speaker\b[^>]*\/>/g, ' ')
        .replaceAll(/<referenced_message\b[^>]*>[\s\S]*?<\/referenced_message>/g, ' ')
        .replaceAll(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .join(' / ')
    .slice(0, MAX_REQUEST_CHARS);

export interface JudgeSameJobsInput {
  agentId: string;
  candidates: TopicWorkflow[];
  current: TopicWorkflow;
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

const readJobBriefs = async ({
  candidates,
  current,
  db,
  userId,
  workspaceId,
}: JudgeSameJobsInput) => {
  const workflows = [current, ...candidates];
  const topicIds = workflows.map((workflow) => workflow.topicId);
  const opening = db
    .select({
      content: sql<string | null>`left(${messages.content}, 2000)`.as('content'),
      position:
        sql<number>`row_number() over (partition by ${messages.topicId} order by ${messages.createdAt} asc)`.as(
          'position',
        ),
      topicId: messages.topicId,
    })
    .from(messages)
    .where(
      and(
        inArray(messages.topicId, topicIds),
        eq(messages.role, 'user'),
        eq(messages.userId, userId),
        workspaceId ? eq(messages.workspaceId, workspaceId) : isNull(messages.workspaceId),
        isNull(messages.threadId),
        notTrashed(messages.isDeleted),
      ),
    )
    .as('opening');

  const [titles, requests] = await Promise.all([
    db
      .select({ id: topics.id, title: topics.title })
      .from(topics)
      .where(inArray(topics.id, topicIds)),
    db
      .select({ content: opening.content, topicId: opening.topicId })
      .from(opening)
      .where(sql`${opening.position} <= ${OPENING_MESSAGES}`)
      .orderBy(asc(opening.topicId), asc(opening.position)),
  ]);
  const titleById = new Map(titles.map((row) => [row.id, row.title]));

  return workflows.map<SelfEvolutionJobBrief>((workflow) => ({
    request: toRequestText(
      requests.filter((row) => row.topicId === workflow.topicId).map((row) => row.content),
    ),
    title: titleById.get(workflow.topicId) ?? '',
    tools: workflow.toolKeys.slice(0, MAX_JOB_TOOLS),
  }));
};

/**
 * Tells which candidate topics did the same job as the current one, from what the user asked for
 * in each, with one decision-model call.
 *
 * Use when:
 * - The candidates already share tools with the current topic, so the call is worth making
 *
 * Returns:
 * - The matching topic ids, in candidate order; `undefined` when no decision model answered, so
 *   the caller picks its own fallback
 */
export const judgeSameJobs = async (input: JudgeSameJobsInput): Promise<string[] | undefined> => {
  const { agentId, candidates, current, db, userId, workspaceId } = input;
  if (candidates.length === 0) return [];

  const candidateIds = candidates.map((candidate) => candidate.topicId);
  const cacheKey = [current.topicId, ...candidateIds].join('|');
  const cached = verdictCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.matches;

  try {
    const [currentBrief, ...candidateBriefs] = await readJobBriefs(input);
    const { keys, questions, state } = chainSelfEvolutionSameJobDecision({
      candidates: candidateBriefs,
      current: currentBrief,
    });
    const { answers } = await new AiGenerationService(db, userId, workspaceId).decide(
      {
        model: DEFAULT_CHANNEL_ROUTING_MODEL,
        provider: DEFAULT_CHANNEL_ROUTING_PROVIDER,
        questions,
        state,
      },
      {
        metadata: { trigger: RequestTrigger.AgentSignal },
        tracing: {
          agentId,
          promptVersion: SELF_EVOLUTION_SAME_JOB_PROMPT_VERSION,
          scenario: TRACING_SCENARIOS.SelfEvolutionSameJob,
          schemaName: 'self_evolution_same_job_decision',
          topicId: current.topicId,
        },
      },
    );
    const matches = candidateIds.filter((_, index) => {
      const answer = answers[keys[index]];
      return answer?.type === 'boolean' && answer.probability >= SAME_JOB_MIN_PROBABILITY;
    });

    if (verdictCache.size >= VERDICT_CACHE_MAX_ENTRIES) verdictCache.clear();
    verdictCache.set(cacheKey, { expiresAt: Date.now() + VERDICT_TTL_MS, matches });

    return matches;
  } catch (error) {
    log('same-job decision failed for topic %s: %O', current.topicId, error);
    return;
  }
};
