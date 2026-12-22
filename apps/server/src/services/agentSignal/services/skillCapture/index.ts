import { messagePlugins, messages, topics } from '@lobechat/database/schemas';
import { isAgentOperationInFlight, type TopicSkillCaptureState } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, max, sql } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { assertAgentUsableBy } from '@/database/utils/agent-access';
import { notTrashed } from '@/database/utils/softDelete';
import { normalizeWorkspaceId } from '@/database/utils/workspace';

import { dispatchSkillManagementRun } from '../../policies/analyzeIntent/actions/skillManagement';
import type { AgentSignalSkillSourceRef } from '../../policies/types';
import type { SelfIterationCompletionPayload } from '../selfIteration/completion';
import {
  findMatchingWorkflows,
  isCapturableWorkflow,
  isWorkflowTool,
  SKILL_CAPTURE_LOOKBACK_DAYS,
  SKILL_CAPTURE_MAX_CANDIDATE_TOPICS,
  SKILL_CAPTURE_MIN_TOPICS,
  type TopicWorkflow,
  toToolKey,
} from './workflow';

/** Other topics handed to the run besides the current one, as comparison material. */
const MAX_EXTRA_SOURCES = 2;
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
}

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
 * The conversation's "Save this workflow as a skill" entry.
 *
 * Why: an agent that runs the same tool workflow every day never learns it unless the user
 * turns on Labs → Self-evolving, which also runs a classifier on every message at the user's
 * cost. This entry asks instead: once the same agent has run the same workflow in
 * {@link SKILL_CAPTURE_MIN_TOPICS} topics, the end of the conversation offers to save it, and
 * one click starts the skill-management run directly — no Labs switch, no per-message model.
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

  /** Per-topic workflow tool sets, newest topic first. */
  private async listWorkflows(agentId: string, options: { since?: Date; topicId?: string }) {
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
          isNotNull(messages.topicId),
          sql`COALESCE(${messages.agentId}, ${topics.agentId}) = ${agentId}`,
          options.topicId ? eq(messages.topicId, options.topicId) : undefined,
          options.since ? gte(messages.createdAt, options.since) : undefined,
        ),
      )
      .groupBy(messages.topicId, messagePlugins.identifier, messagePlugins.apiName);

    const byTopic = new Map<
      string,
      { calls: number; lastAt: number; tools: Map<string, number> }
    >();
    for (const row of rows) {
      if (!row.topicId || !isWorkflowTool(row.identifier)) continue;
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

  private async resolve(agentId: string, topicId: string): Promise<SuggestionDetail> {
    const [current] = await this.listWorkflows(agentId, { topicId });
    const states = await this.readStates([topicId]);
    const state = await this.settleState(states.get(topicId));
    if (!current) return { ...EMPTY, ...(state ? { state } : {}) };

    const tools = current.toolKeys.slice(0, SUGGESTION_TOOL_LIMIT);
    if (state) return { ...EMPTY, current, state, tools };
    if (!isCapturableWorkflow(current)) return { ...EMPTY, current, tools };

    const since = new Date(Date.now() - SKILL_CAPTURE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
    const candidates = (await this.listWorkflows(agentId, { since })).slice(
      0,
      SKILL_CAPTURE_MAX_CANDIDATE_TOPICS,
    );
    const matches = findMatchingWorkflows(current, candidates);
    const topicCount = matches.length + 1;

    // A workflow the user already saved or dismissed from another topic is not offered again.
    const matchStates = await this.readStates(matches.map((match) => match.topicId));
    const handled = matchStates.size > 0;

    return {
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
      ...suggestion
    } = await this.resolve(agentId, topicId);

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

    const toolKeys = detail.current.toolKeys;
    const running: TopicSkillCaptureState = {
      at: new Date().toISOString(),
      status: 'running',
      toolKeys,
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
          metadata.skillCapture.at === detail.state?.at,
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
          'The user clicked "Save this workflow as a skill" at the end of a conversation.',
          `This agent ran the same tool workflow in ${detail.topicCount} conversations in the last ${SKILL_CAPTURE_LOOKBACK_DAYS} days.`,
          `Tools it uses, most called first: ${toolKeys.join(', ')}.`,
          'Capture that workflow as one managed skill the agent can follow next time.',
        ].join('\n'),
        reason: 'explicit user request from the conversation entry',
        sourceId: `skill-capture:${topicId}`,
        sources,
        threadTitle: 'Save as skill',
        topicId,
        trigger: 'user',
        userId: this.userId,
        // The user started it, so they watch it: a thread under the last reply, not a hidden run.
        visible: true,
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
  };

  /**
   * Writes the finished run's outcome onto the topic the user clicked from.
   *
   * Use when:
   * - A skill-management run marked `trigger: 'user'` completes
   *
   * Expects:
   * - `reason` is the run's completion reason; a pause records nothing, and a run cut short
   *   (interrupted, step limit) without a skill is a failure, not "already covered"
   */
  recordCompletion = async (selfIteration: SelfIterationCompletionPayload, reason?: string) => {
    const { marker } = selfIteration;
    if (marker.kind !== 'skill' || marker.trigger !== 'user' || !marker.topicId) return;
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
