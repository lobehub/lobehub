import { agents, messagePlugins, messages, topics } from '@lobechat/database/schemas';
import { isAgentOperationInFlight, type TopicSkillCaptureState } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import {
  and,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  or,
  sql,
} from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { assertAgentUsableBy } from '@/database/utils/agent-access';
import { notTrashed } from '@/database/utils/softDelete';
import { normalizeWorkspaceId } from '@/database/utils/workspace';
import { assertCanEditResource } from '@/server/services/resourcePermission';

import { acquireAgentSignalDailyBudget, describeBudgetDenial } from '../../budget';
import { dispatchSkillManagementRun } from '../../policies/analyzeIntent/actions/skillManagement';
import type { AgentSignalSkillSourceRef } from '../../policies/types';
import type { SelfIterationCompletionPayload } from '../selfIteration/completion';
import { judgeSameJobs } from './sameJob';
import {
  findMatchingWorkflows,
  isCapturableWorkflow,
  isWorkflowTool,
  pickJudgeCandidates,
  SKILL_CAPTURE_LOOKBACK_DAYS,
  SKILL_CAPTURE_MAX_CANDIDATE_TOPICS,
  SKILL_CAPTURE_MIN_TOPICS,
  type TopicWorkflow,
  toToolKey,
} from './workflow';

const log = debug('lobe-server:agent-signal:skill-capture');

/** Other topics handed to the run besides the current one, as comparison material. */
const MAX_EXTRA_SOURCES = 2;
/** Conversations whose tool calls are read in one query, and how many such reads a lookup makes. */
const TOPIC_PAGE_SIZE = SKILL_CAPTURE_MAX_CANDIDATE_TOPICS;
const MAX_TOPIC_PAGES = 5;
/** Conversations of one night compared with earlier ones, newest first. */
const MAX_NIGHTLY_TOPICS = 8;
/** Tools named in the suggestion copy. */
const SUGGESTION_TOOL_LIMIT = 5;
/**
 * How long a `running` state may lack a live run behind it: covers dispatch before the
 * operation exists, and the gap between a run finishing and its outcome being recorded.
 */
const RUNNING_GRACE_MS = 2 * 60_000;
/** Completion reasons of a run that only paused; its outcome is still to come. */
const PAUSED_REASONS = new Set([
  'waiting_for_async_tool',
  'waiting_for_client',
  'waiting_for_human',
]);

export interface SkillCaptureSuggestion {
  /** True when the entry should be offered: no state yet and the workflow repeats. */
  eligible: boolean;
  /** This topic's own entry state, once the user acted on it. */
  state?: TopicSkillCaptureState;
  /** The workflow's most used tools, for the entry copy. */
  tools: string[];
  /** Topics sharing the workflow, the current one included. */
  topicCount: number;
}

interface SuggestionDetail extends SkillCaptureSuggestion {
  current?: TopicWorkflow;
  matches: TopicWorkflow[];
  /** `at` of the failed attempt stored on the topic, which a new run may replace. */
  retryAt?: string;
}

interface ResolveOptions {
  /** Recent workflows of the agent, when the caller already read them. */
  candidates?: TopicWorkflow[];
  /**
   * Who would act on the answer. The nightly review writes without asking, so it needs the
   * same-job judge to have answered; the entry falls back to comparing tools, since the user
   * decides.
   *
   * @default 'user'
   */
  origin?: 'nightly-review' | 'user';
}

/** A nightly run that failed is not the user's failure: the entry is offered as if untried. */
const isSilentNightlyFailure = (state: TopicSkillCaptureState) =>
  state.trigger === 'nightly-review' && state.status === 'failed';

const EMPTY: SuggestionDetail = { eligible: false, matches: [], topicCount: 0, tools: [] };

const readSkillMutation = (data: unknown) => {
  if (!data || typeof data !== 'object') return undefined;
  const record = data as Record<string, unknown>;
  if (typeof record.status === 'string' && record.status.startsWith('skipped')) return undefined;
  const target =
    record.target && typeof record.target === 'object'
      ? (record.target as Record<string, unknown>)
      : {};
  const skillDocumentId =
    (typeof record.skillDocumentId === 'string' && record.skillDocumentId) ||
    (typeof target.id === 'string' && target.id) ||
    undefined;
  if (!skillDocumentId) return undefined;
  const title =
    (typeof target.title === 'string' && target.title) ||
    (typeof record.title === 'string' && record.title) ||
    undefined;

  return { skillDocumentId, ...(title ? { skillTitle: title } : {}) };
};

/**
 * Finds the job an agent keeps repeating and has the Skill Curator save it as a skill: from the
 * conversation's "Save this workflow as a skill" entry, or from the nightly review.
 *
 * Why: an agent that does the same job every day never learns it unless the user turns on
 * Labs → Self-evolving, which also runs a classifier on every message at the user's cost. Here,
 * once the same agent has done the same job in {@link SKILL_CAPTURE_MIN_TOPICS} topics, the end
 * of the conversation offers to save it, and a night that goes by without an answer saves it.
 * Tools narrow the field and one small decision call confirms the match (see
 * {@link judgeSameJobs}); no model runs on a conversation that shares no tools with others.
 *
 * State lives on the topic (`metadata.skillCapture`): any topic of the workflow carrying it
 * hides the entry, so one workflow is offered once whether the user saved or dismissed it.
 */
export class SkillCaptureService {
  private readonly db: LobeChatDatabase;
  private readonly userId: string;
  private readonly workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = normalizeWorkspaceId(workspaceId) ?? undefined;
  }

  private messageScope() {
    return and(
      eq(messages.userId, this.userId),
      this.workspaceId ? eq(messages.workspaceId, this.workspaceId) : isNull(messages.workspaceId),
      notTrashed(messages.isDeleted),
    );
  }

  private topicModel() {
    return new TopicModel(this.db, this.userId, this.workspaceId);
  }

  /**
   * Workflows of the agent's recent conversations, newest first, up to `limit`.
   *
   * Reads the conversations first and then only their tool calls. An agent used all day has tens
   * of thousands of messages in the lookback window, and this runs each time a reply finishes, so
   * reading them all to keep the newest few conversations took up to half a minute.
   */
  private async listRecentWorkflows(agentId: string, since: Date, limit: number) {
    const workflows: Awaited<ReturnType<typeof this.listWorkflows>> = [];

    for (let page = 0; page < MAX_TOPIC_PAGES && workflows.length < limit; page += 1) {
      const recent = await this.db
        .select({ id: topics.id })
        .from(topics)
        .where(
          and(
            eq(topics.userId, this.userId),
            this.workspaceId
              ? eq(topics.workspaceId, this.workspaceId)
              : isNull(topics.workspaceId),
            gte(topics.updatedAt, since),
            or(
              eq(topics.agentId, agentId),
              // A group or an older conversation names its agent on the messages.
              and(
                or(isNull(topics.agentId), isNotNull(topics.groupId)),
                exists(
                  this.db
                    .select({ id: messages.id })
                    .from(messages)
                    .where(and(eq(messages.topicId, topics.id), eq(messages.agentId, agentId))),
                ),
              ),
            ),
          ),
        )
        .orderBy(desc(topics.updatedAt), desc(topics.id))
        .limit(TOPIC_PAGE_SIZE)
        .offset(page * TOPIC_PAGE_SIZE);
      if (recent.length === 0) break;

      workflows.push(
        ...(await this.listWorkflows(agentId, { since, topicIds: recent.map(({ id }) => id) })),
      );
      if (recent.length < TOPIC_PAGE_SIZE) break;
    }

    return workflows.slice(0, limit);
  }

  /** Per-topic workflow tool sets of the given topics, newest topic first. */
  private async listWorkflows(agentId: string, options: { since?: Date; topicIds: string[] }) {
    const rows = await this.db
      .select({
        apiName: messagePlugins.apiName,
        calls: count(messagePlugins.id),
        identifier: messagePlugins.identifier,
        lastAt: max(messages.createdAt),
        topicId: messages.topicId,
      })
      .from(messages)
      .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .leftJoin(topics, eq(topics.id, messages.topicId))
      .where(
        and(
          this.messageScope(),
          sql`COALESCE(${messages.agentId}, ${topics.agentId}) = ${agentId}`,
          inArray(messages.topicId, options.topicIds),
          options.since ? gte(messages.createdAt, options.since) : undefined,
        ),
      )
      .groupBy(messages.topicId, messagePlugins.identifier, messagePlugins.apiName);

    const byTopic = new Map<
      string,
      { calls: number; lastAt: number; tools: Map<string, number> }
    >();
    for (const row of rows) {
      if (!row.topicId || !isWorkflowTool(row.identifier, row.apiName)) continue;
      const key = toToolKey(row.identifier, row.apiName);
      const entry = byTopic.get(row.topicId) ?? { calls: 0, lastAt: 0, tools: new Map() };
      const calls = Number(row.calls);
      entry.calls += calls;
      entry.tools.set(key, (entry.tools.get(key) ?? 0) + calls);
      entry.lastAt = Math.max(entry.lastAt, row.lastAt ? new Date(row.lastAt).getTime() : 0);
      byTopic.set(row.topicId, entry);
    }

    return [...byTopic.entries()]
      .sort((a, b) => b[1].lastAt - a[1].lastAt)
      .map(([topicId, entry]) => ({
        calls: entry.calls,
        toolKeys: [...entry.tools.entries()].sort((a, b) => b[1] - a[1]).map(([key]) => key),
        topicId,
      }));
  }

  private async readStates(topicIds: string[]) {
    if (topicIds.length === 0) return new Map<string, TopicSkillCaptureState>();
    const rows = await this.db
      .select({
        id: topics.id,
        state: sql<TopicSkillCaptureState | null>`${topics.metadata}->'skillCapture'`,
      })
      .from(topics)
      .where(and(inArray(topics.id, topicIds), eq(topics.userId, this.userId)));

    return new Map(rows.flatMap((row) => (row.state ? [[row.id, row.state] as const] : [])));
  }

  /**
   * Turns a stored `running` state into `failed` once no run stands behind it. A run that
   * errors or is abandoned never reaches {@link recordCompletion}, so without this the entry
   * would shimmer forever with no way to retry. Derived on read; nothing is written.
   */
  private async settleState(
    state: TopicSkillCaptureState | undefined,
  ): Promise<TopicSkillCaptureState | undefined> {
    if (state?.status !== 'running') return state;

    const operation = state.operationId
      ? await new AgentOperationModel(this.db, this.userId, this.workspaceId).findById(
          state.operationId,
        )
      : undefined;
    // The inactivity watchdog settles a stuck operation, so an in-flight one is trusted.
    if (operation && isAgentOperationInFlight(operation.status)) return state;

    const failed: TopicSkillCaptureState = { ...state, status: 'failed' };
    if (operation && operation.status !== 'done') return failed;

    const since = operation?.completedAt?.getTime() ?? new Date(state.at).getTime();
    return Date.now() - since > RUNNING_GRACE_MS ? failed : state;
  }

  /** Recent workflows of the agent, compared against the current one. */
  private async listCandidates(agentId: string) {
    const since = new Date(Date.now() - SKILL_CAPTURE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);

    return this.listRecentWorkflows(agentId, since, SKILL_CAPTURE_MAX_CANDIDATE_TOPICS);
  }

  private async resolve(
    agentId: string,
    topicId: string,
    { candidates: knownCandidates, origin = 'user' }: ResolveOptions = {},
  ): Promise<SuggestionDetail> {
    const [current] = await this.listWorkflows(agentId, { topicIds: [topicId] });
    const states = await this.readStates([topicId]);
    const settled = await this.settleState(states.get(topicId));
    const state =
      settled && origin === 'user' && isSilentNightlyFailure(settled) ? undefined : settled;
    const retry = settled?.status === 'failed' ? { retryAt: settled.at } : {};
    if (!current) return { ...EMPTY, ...retry, ...(state ? { state } : {}) };

    const tools = current.toolKeys.slice(0, SUGGESTION_TOOL_LIMIT);
    if (state) return { ...EMPTY, ...retry, current, state, tools };
    if (!isCapturableWorkflow(current)) return { ...EMPTY, ...retry, current, tools };

    const candidates = knownCandidates ?? (await this.listCandidates(agentId));
    const candidateStates = await this.readStates(candidates.map((item) => item.topicId));
    const handledIds = new Set(
      [...candidateStates].flatMap(([id, item]) =>
        origin === 'user' && isSilentNightlyFailure(item) ? [] : [id],
      ),
    );
    const judged = pickJudgeCandidates(current, candidates, handledIds);
    // Not enough topics even if all of them match: no model call.
    if (judged.length + 1 < SKILL_CAPTURE_MIN_TOPICS) {
      return { ...EMPTY, ...retry, current, topicCount: 1, tools };
    }

    const sameJobIds = await judgeSameJobs({
      agentId,
      candidates: judged,
      current,
      db: this.db,
      userId: this.userId,
      ...(this.workspaceId ? { workspaceId: this.workspaceId } : {}),
    });
    if (!sameJobIds && origin === 'nightly-review') return { ...EMPTY, ...retry, current, tools };

    const matches = sameJobIds
      ? judged.filter((candidate) => sameJobIds.includes(candidate.topicId))
      : findMatchingWorkflows(current, candidates);
    const topicCount = matches.length + 1;

    // A workflow already saved or dismissed from another topic is not offered again.
    const handled = matches.some((match) => handledIds.has(match.topicId));

    return {
      ...retry,
      current,
      eligible: !handled && topicCount >= SKILL_CAPTURE_MIN_TOPICS,
      matches,
      topicCount,
      tools,
    };
  }

  /**
   * Whether the end of this topic should offer to save its workflow as a skill.
   *
   * Expects:
   * - The caller may use `agentId`; this re-checks it
   */
  getSuggestion = async (agentId: string, topicId: string): Promise<SkillCaptureSuggestion> => {
    await assertAgentUsableBy(this.db, agentId, {
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    const {
      current: _current,
      matches: _matches,
      retryAt: _retryAt,
      ...suggestion
    } = await this.resolve(agentId, topicId);
    // The user never asked for a nightly run, so one that found nothing to save says nothing.
    const { state } = suggestion;
    if (state?.trigger === 'nightly-review' && state.status === 'done' && !state.skillDocumentId) {
      return { eligible: false, tools: suggestion.tools, topicCount: suggestion.topicCount };
    }

    return suggestion;
  };

  /** Hides the entry for this workflow without saving it. */
  dismiss = async (agentId: string, topicId: string): Promise<TopicSkillCaptureState> => {
    await assertAgentUsableBy(this.db, agentId, {
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    const detail = await this.resolve(agentId, topicId);
    const state: TopicSkillCaptureState = {
      at: new Date().toISOString(),
      status: 'dismissed',
      toolKeys: detail.current?.toolKeys ?? [],
    };
    await this.topicModel().updateMetadata(topicId, { skillCapture: state });

    return state;
  };

  /**
   * Starts the skill-management run for this topic's workflow, on the user's click.
   *
   * The run works in a thread under the topic's last reply, so the user can open it and follow
   * along, and reads this topic in full with `lh topic view`, plus up to
   * {@link MAX_EXTRA_SOURCES} other topics of the same workflow to tell stable steps from
   * per-run values. It is marked `trigger: 'user'`, so its receipt and this topic's state are
   * written even with Labs → Self-evolving off.
   *
   * Returns:
   * - The topic's entry state; an existing `running` / `done` state is returned unchanged, so a
   *   double click starts one run
   */
  capture = async (agentId: string, topicId: string): Promise<TopicSkillCaptureState> => {
    await assertAgentUsableBy(this.db, agentId, {
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    const detail = await this.resolve(agentId, topicId);
    if (detail.state && detail.state.status !== 'failed' && detail.state.status !== 'dismissed') {
      return detail.state;
    }
    if (!detail.current || !isCapturableWorkflow(detail.current)) {
      // The user clicked on a conversation with nothing to save: a refusal, not a server fault.
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'This conversation has no tool workflow to save as a skill.',
      });
    }

    return this.start(agentId, topicId, detail.current, detail, 'user');
  };

  /**
   * Saves one job the agent repeated, on a night the user did not decide themselves.
   *
   * Looks at the night's conversations, newest first, and starts at most one Skill Curator run,
   * in the background, for the first job done in {@link SKILL_CAPTURE_MIN_TOPICS} topics that
   * nobody saved or dismissed yet. The run is marked `trigger: 'nightly-review'`, so its receipt
   * and the conversation's entry are written with Labs → Self-evolving off.
   *
   * Expects:
   * - `since` is the start of the reviewed window
   *
   * Returns:
   * - The started run's state, or `undefined` when nothing repeats, the agent's tools are not
   *   LobeHub's (a CLI agent), the user may not edit the agent, or the day's budget is spent
   */
  captureNightly = async (
    agentId: string,
    options: { since: Date },
  ): Promise<TopicSkillCaptureState | undefined> => {
    await assertAgentUsableBy(this.db, agentId, {
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    const [agent] = await this.db
      .select({ agencyConfig: agents.agencyConfig })
      .from(agents)
      .where(eq(agents.id, agentId))
      .limit(1);
    if (!agent || agent.agencyConfig?.heterogeneousProvider) return;

    const recent = await this.listRecentWorkflows(agentId, options.since, MAX_NIGHTLY_TOPICS);
    if (recent.length === 0) return;
    if (!(await this.canEditAgent(agentId))) return;

    const candidates = await this.listCandidates(agentId);
    for (const { topicId } of recent) {
      const detail = await this.resolve(agentId, topicId, {
        candidates,
        origin: 'nightly-review',
      });
      if (!detail.eligible || !detail.current) continue;

      const budget = await acquireAgentSignalDailyBudget({
        kind: 'skill-curation',
        userId: this.userId,
      });
      if (!budget.allowed) {
        log('nightly skill run skipped agent=%s: %s', agentId, describeBudgetDenial(budget));
        return;
      }

      return this.start(agentId, topicId, detail.current, detail, 'nightly-review');
    }

    return;
  };

  /** A member who may only use a shared agent cannot change its skills: do not pay for the run. */
  private async canEditAgent(agentId: string) {
    try {
      await assertCanEditResource({
        db: this.db,
        resourceId: agentId,
        resourceType: 'agent',
        userId: this.userId,
        ...(this.workspaceId ? { workspaceId: this.workspaceId } : {}),
      });
      return true;
    } catch (error) {
      if (error instanceof TRPCError && error.code === 'FORBIDDEN') return false;
      throw error;
    }
  }

  /** Claims the topic and dispatches the Skill Curator for its workflow. */
  private async start(
    agentId: string,
    topicId: string,
    current: TopicWorkflow,
    detail: SuggestionDetail,
    trigger: 'nightly-review' | 'user',
  ): Promise<TopicSkillCaptureState> {
    const byUser = trigger === 'user';
    const toolKeys = current.toolKeys;
    const running: TopicSkillCaptureState = {
      at: new Date().toISOString(),
      status: 'running',
      toolKeys,
      ...(byUser ? {} : { trigger: 'nightly-review' as const }),
    };
    // Claim under the row lock so two clicks cannot both dispatch.
    const claimed = await this.topicModel().updateMetadata(
      topicId,
      { skillCapture: running },
      {
        onlyIf: (metadata) =>
          !metadata?.skillCapture ||
          metadata.skillCapture.status === 'failed' ||
          metadata.skillCapture.status === 'dismissed' ||
          // Stored as `running` but settled as failed on read: retry exactly that attempt.
          metadata.skillCapture.at === detail.retryAt,
      },
    );
    if (claimed.length === 0) {
      const states = await this.readStates([topicId]);
      return states.get(topicId) ?? running;
    }

    const [lastAssistant] = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          this.messageScope(),
          eq(messages.topicId, topicId),
          isNull(messages.threadId),
          eq(messages.role, 'assistant'),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(1);

    const sources: AgentSignalSkillSourceRef[] = [
      { topicId },
      ...detail.matches.slice(0, MAX_EXTRA_SOURCES).map((match) => ({ topicId: match.topicId })),
    ];

    try {
      const { operationId, threadId } = await dispatchSkillManagementRun({
        agentId,
        ...(lastAssistant ? { assistantMessageId: lastAssistant.id } : {}),
        db: this.db,
        message: [
          byUser
            ? 'The user clicked "Save this workflow as a skill" at the end of a conversation.'
            : 'The nightly review found a job this agent keeps repeating. The user did not ask for this run and is not watching it.',
          `This agent did the same job in ${detail.topicCount} conversations in the last ${SKILL_CAPTURE_LOOKBACK_DAYS} days.`,
          `Tools it uses, most called first: ${toolKeys.join(', ')}.`,
          'Capture that workflow as one managed skill the agent can follow next time.',
        ].join('\n'),
        reason: byUser
          ? 'explicit user request from the conversation entry'
          : 'repeated job found by the nightly review',
        sourceId: `skill-capture:${topicId}`,
        sources,
        threadTitle: 'Save as skill',
        topicId,
        trigger,
        userId: this.userId,
        // A run the user started works in a thread under the last reply, where they watch it.
        visible: byUser,
        ...(this.workspaceId ? { workspaceId: this.workspaceId } : {}),
      });

      const state: TopicSkillCaptureState = {
        ...running,
        operationId,
        ...(threadId ? { threadId } : {}),
        ...(threadId && lastAssistant ? { sourceMessageId: lastAssistant.id } : {}),
      };
      await this.topicModel().updateMetadata(topicId, { skillCapture: state });

      return state;
    } catch (error) {
      await this.topicModel().updateMetadata(topicId, {
        skillCapture: { ...running, at: new Date().toISOString(), status: 'failed' },
      });
      throw error;
    }
  }

  /**
   * Writes the finished run's outcome onto the topic the user clicked from.
   *
   * Use when:
   * - A skill run marked with a `trigger` (the user's click or the nightly review) completes
   *
   * Expects:
   * - `reason` is the run's completion reason; a pause records nothing, and a run cut short
   *   (interrupted, step limit) without a skill is a failure, not "already covered"
   */
  recordCompletion = async (selfIteration: SelfIterationCompletionPayload, reason?: string) => {
    const { marker } = selfIteration;
    if (marker.kind !== 'skill' || !marker.trigger || !marker.topicId) return;
    if (reason && PAUSED_REASONS.has(reason)) return;

    const skill = selfIteration.mutations.map((item) => readSkillMutation(item.data)).find(Boolean);
    const topicId = marker.topicId;
    const previous = (await this.readStates([topicId])).get(topicId);
    if (previous?.status !== 'running') return;

    await this.topicModel().updateMetadata(
      topicId,
      {
        skillCapture: {
          ...previous,
          at: new Date().toISOString(),
          status: skill || !reason || reason === 'done' ? 'done' : 'failed',
          ...skill,
        },
      },
      { onlyIf: (metadata) => metadata?.skillCapture?.status === 'running' },
    );
  };
}
