import {
  buildMemberInstruction,
  deriveFlowRuns,
  describeFlow,
  diffFlowConfig,
  dropAbandonedBranches,
  type FlowRun,
  type FlowSourceMessage,
  GroupManagementApiName,
  GroupManagementIdentifier,
  normalizeFlowSteps,
  planFlowStep,
  type RunFlowStepParams,
  type UpdateFlowParams,
} from '@lobechat/builtin-tool-group-management';
import type {
  BuiltinServerRuntimeOutput,
  GroupFlowConfigSnapshot,
  GroupFlowHoldStamp,
  GroupFlowStepStamp,
  GroupFlowUpdateState,
  GroupRunLimits,
} from '@lobechat/types';
import {
  agentIdentityLabel,
  getGroupMemberAnchorIndex,
  GroupRunLimitsSchema,
} from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';

import { ChatGroupModel } from '@/database/models/chatGroup';
import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { assertCanPerformResourceAction } from '../resourcePermission';
import type { ToolExecutionContext } from '../toolExecution/types';

/** A run is a few dozen rows; this only keeps a very long topic from being read whole. */
const MAX_TOPIC_ROWS = 600;

const fail = (content: string, code: string, state?: Record<string, any>) => ({
  content,
  error: { code, message: content },
  state,
  success: false,
});

interface GroupFlowScope {
  assistantMessageId?: string;
  db: LobeChatDatabase;
  groupId: string;
  operationId?: string;
  topicId: string;
  userId: string;
  workspaceId?: string;
}

export class GroupFlowService {
  private readonly groupModel: ChatGroupModel;

  constructor(private readonly scope: GroupFlowScope) {
    this.groupModel = new ChatGroupModel(scope.db, scope.userId, scope.workspaceId);
  }

  static fromToolContext(ctx: ToolExecutionContext): GroupFlowService | undefined {
    if (!ctx.serverDB || !ctx.userId || !ctx.groupId || !ctx.topicId) return undefined;
    return new GroupFlowService({
      assistantMessageId: ctx.assistantMessageId,
      db: ctx.serverDB,
      groupId: ctx.groupId,
      operationId: ctx.operationId,
      topicId: ctx.topicId,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId ?? undefined,
    });
  }

  private async loadGroup() {
    const [group, roster] = await Promise.all([
      this.groupModel.findById(this.scope.groupId),
      this.groupModel.getGroupAgentsWithMeta(this.scope.groupId),
    ]);
    const names = new Map(
      roster.map((member) => [member.agentId, agentIdentityLabel(member, 'Untitled Agent')]),
    );
    return {
      getName: (agentId: string) => names.get(agentId),
      group,
      memberIds: roster
        .filter((member) => member.role !== 'supervisor')
        .map((member) => member.agentId),
    };
  }

  /** The topic as the flow sees it: what was said, and every flow call with its members. */
  private async loadSource() {
    const { db, topicId, userId, workspaceId } = this.scope;
    const rows = await db
      .select({
        agentId: messages.agentId,
        apiName: messagePlugins.apiName,
        content: messages.content,
        createdAt: messages.createdAt,
        id: messages.id,
        identifier: messagePlugins.identifier,
        metadata: messages.metadata,
        parentId: messages.parentId,
        role: messages.role,
        state: messagePlugins.state,
        updatedAt: messages.updatedAt,
        usage: messages.usage,
      })
      .from(messages)
      .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .where(
        and(
          eq(messages.topicId, topicId),
          isNull(messages.threadId),
          workspaceId
            ? eq(messages.workspaceId, workspaceId)
            : and(eq(messages.userId, userId), isNull(messages.workspaceId)),
          or(
            inArray(messages.role, ['user', 'assistant']),
            and(
              eq(messages.role, 'tool'),
              eq(messagePlugins.identifier, GroupManagementIdentifier),
              eq(messagePlugins.apiName, GroupManagementApiName.runFlowStep),
            ),
          ),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(MAX_TOPIC_ROWS);

    const source = rows.map((row): FlowSourceMessage => {
      const metadata = row.metadata as Record<string, any> | null;
      const index = getGroupMemberAnchorIndex({ metadata, role: row.role });
      return {
        agentId: row.agentId,
        content: row.content,
        cost: (row.usage as { cost?: number } | null)?.cost ?? metadata?.usage?.cost,
        createdAt: row.createdAt.getTime(),
        id: row.id,
        memberAnchor:
          index === undefined
            ? undefined
            : { agentId: metadata?.groupMemberAnchor?.agentId, index },
        parentId: row.parentId,
        pluginState: row.state as Record<string, any> | null,
        role: row.role,
        updatedAt: row.updatedAt.getTime(),
      };
    });
    return dropAbandonedBranches(source, this.scope.assistantMessageId).toSorted(
      (a, b) => a.createdAt - b.createdAt,
    );
  }

  /** When the flow was last set up or changed by talk in this topic. */
  private async flowUpdatedAt() {
    const { db, topicId, userId, workspaceId } = this.scope;
    const [row] = await db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .where(
        and(
          eq(messages.topicId, topicId),
          isNull(messages.threadId),
          workspaceId
            ? eq(messages.workspaceId, workspaceId)
            : and(eq(messages.userId, userId), isNull(messages.workspaceId)),
          eq(messages.role, 'tool'),
          eq(messagePlugins.identifier, GroupManagementIdentifier),
          eq(messagePlugins.apiName, GroupManagementApiName.updateFlow),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(1);
    return row?.createdAt.getTime();
  }

  /** Models like to queue the whole flow in one message; only the first call counts. */
  private async isFirstCallOfMessage(toolCallId?: string) {
    if (!this.scope.assistantMessageId || !toolCallId) return true;
    const [row] = await this.scope.db
      .select({ tools: messages.tools })
      .from(messages)
      .where(eq(messages.id, this.scope.assistantMessageId));
    const calls = Array.isArray(row?.tools)
      ? (row.tools as { apiName?: string; id?: string; identifier?: string }[]).filter(
          (tool) =>
            tool.identifier === GroupManagementIdentifier &&
            tool.apiName === GroupManagementApiName.runFlowStep,
        )
      : [];
    return calls.length === 0 || calls[0].id === toolCallId;
  }

  async runStep(
    params: RunFlowStepParams,
    ctx: ToolExecutionContext,
  ): Promise<BuiltinServerRuntimeOutput> {
    if (!ctx.agentMember)
      return fail(
        'The flow can not run here: this run can not dispatch group members. Do not retry.',
        'AGENT_MEMBER_UNAVAILABLE',
      );
    if (!(await this.isFirstCallOfMessage(ctx.toolCallId)))
      return fail(
        'One step at a time: only the first runFlowStep of a message runs. Wait for its result, then call it again.',
        'FLOW_STEP_ONE_AT_A_TIME',
      );

    const [{ getName, group, memberIds }, source, flowUpdatedAt] = await Promise.all([
      this.loadGroup(),
      this.loadSource(),
      this.flowUpdatedAt(),
    ]);
    const run = deriveFlowRuns(source).at(-1);
    this.settleCutOffStep(run);
    const userMessages = source.filter((message) => message.role === 'user');

    const result = planFlowStep(params, {
      flowSteps: group?.config?.flow?.steps ?? [],
      flowUpdatedAt,
      limits: group?.config?.limits,
      memberIds,
      run,
      stepByStep: group?.config?.flow?.stepByStep,
      userSpokeAt: userMessages.at(-1)?.createdAt,
    });

    if (!result.ok) {
      const { refusal } = result;
      const stamp: GroupFlowHoldStamp | undefined =
        refusal.code === 'hold' && run
          ? { hold: refusal.hold, runId: run.id, stepId: refusal.stepId }
          : undefined;
      // Having to ask the user is how a flow works, not a failed call.
      if (stamp) return { content: refusal.message, state: { flow: stamp }, success: true };
      if (refusal.code === 'justSet' || refusal.code === 'recover')
        return { content: refusal.message, success: true };
      return fail(refusal.message, `FLOW_${refusal.code.toUpperCase()}`);
    }

    const { plan } = result;
    const note = params.note?.trim() || undefined;
    const stamp: GroupFlowStepStamp = {
      agentIds: plan.agentIds,
      attempt: plan.attempt,
      limitLifted: plan.limitLifted || undefined,
      note,
      only: plan.only || undefined,
      operationId: this.scope.operationId,
      retry: plan.retry || undefined,
      runId: plan.isNewRun ? `run_${nanoid(12)}` : run!.id,
      stepId: plan.step.id,
      steps: plan.steps,
    };

    if (plan.step.type === 'confirm')
      return {
        content: [
          `Step ${plan.index + 1} "${plan.step.title}" waits for the user.`,
          plan.step.instruction && `What they look at: ${plan.step.instruction}`,
          'Say in one or two sentences what is ready, including anything that went back and forth, and ask whether to go on or what to change. The user has buttons for both and can open the full result, so do not repeat it. Then end your turn.',
        ]
          .filter(Boolean)
          .join('\n'),
        state: { flow: stamp, status: 'completed' },
        success: true,
      };

    if (plan.step.type === 'leader') {
      const isLast = plan.only || plan.index === plan.steps.length - 1;
      return {
        content: [
          `Step ${plan.index + 1} "${plan.step.title}" is yours.`,
          plan.step.instruction && `What to do: ${plan.step.instruction}`,
          note && `Note: ${note}`,
          'Write the complete result to the user now, based on the results above.',
          isLast
            ? 'It is the last step: the run ends with your reply.'
            : 'After that call runFlowStep to go on.',
        ]
          .filter(Boolean)
          .join('\n'),
        state: { flow: stamp, status: 'completed' },
        success: true,
      };
    }

    // Everything the user said for this run: the request that started it and what came since.
    const runStart = plan.isNewRun ? Number.POSITIVE_INFINITY : run!.startedAt;
    const firstRequest = userMessages.findLast((message) => message.createdAt <= runStart);
    const userRequests = [
      ...(firstRequest ? [firstRequest] : []),
      ...userMessages.filter((message) => message.createdAt > runStart),
    ]
      .map((message) => message.content ?? '')
      .filter((content) => content.trim());

    const { errors, started } = await ctx.agentMember.run({
      members: plan.agentIds.map((agentId) => ({
        agentId,
        instruction: buildMemberInstruction({
          agentId,
          getName,
          note,
          plan,
          run,
          userRequests,
        }),
        title: plan.step.title,
      })),
      mode: 'isolated',
      onComplete: 'resume',
      state: { flow: stamp },
      timeout: group?.config?.limits?.maxDuration
        ? Math.max(60_000, group.config.limits.maxDuration * 60_000 - (run?.duration ?? 0))
        : undefined,
    });
    if (!started)
      return fail(
        `Nobody could start on step ${plan.index + 1} "${plan.step.title}".\n${(errors ?? []).map((error) => `- ${error}`).join('\n')}`,
        'AGENT_MEMBER_START_FAILED',
      );

    return {
      content: '',
      deferred: true,
      state: { flow: stamp, status: 'pending' },
      success: true,
    };
  }

  /**
   * A step another operation started and never finished was cut off: the user
   * pressed stop. This call comes from a later operation, so it can not still be
   * running, and the user may pick it up again.
   */
  private settleCutOffStep(run?: FlowRun) {
    const last = run?.executions.at(-1);
    if (!last || last.status !== 'pending') return;
    const step = last.steps.find((item) => item.id === last.stepId);
    if (step?.type === 'leader') return;
    if (last.operationId && last.operationId === this.scope.operationId) return;
    last.status = 'error';
    last.endedAt = last.startedAt;
    for (const member of last.members) if (member.status === 'pending') member.status = 'error';
  }

  async updateFlow(params: UpdateFlowParams): Promise<BuiltinServerRuntimeOutput> {
    const { db, groupId, userId, workspaceId } = this.scope;
    if (!params.steps && !params.limits && params.stepByStep === undefined)
      return fail('Nothing to change: pass steps, stepByStep or limits.', 'INVALID_ARGUMENTS');

    if (workspaceId)
      await assertCanPerformResourceAction({
        action: 'edit',
        db,
        resourceId: groupId,
        resourceType: 'agentGroup',
        userId,
        workspaceId,
      });

    const { getName, group, memberIds } = await this.loadGroup();
    if (!group) return fail(`Group "${groupId}" not found.`, 'GROUP_NOT_FOUND');

    const before: GroupFlowConfigSnapshot = {
      flow: group.config?.flow ?? null,
      limits: group.config?.limits ?? null,
    };
    let steps = before.flow?.steps ?? [];
    if (params.steps) {
      if (!Array.isArray(params.steps))
        return fail('steps must be a JSON array of steps, not a string.', 'INVALID_ARGUMENTS');
      const normalized = normalizeFlowSteps(params.steps, memberIds);
      if (normalized.errors.length > 0)
        return fail(
          `The flow was not changed.\n${normalized.errors.map((error) => `- ${error}`).join('\n')}`,
          'INVALID_FLOW',
        );
      steps = normalized.steps;
    }
    const stepByStep = params.stepByStep ?? before.flow?.stepByStep;

    const merged: Record<string, unknown> = { ...before.limits, ...params.limits };
    const limits = Object.fromEntries(
      Object.entries(merged).filter(([, value]) => value !== null && value !== undefined),
    );
    const parsed = GroupRunLimitsSchema.safeParse(limits);
    if (!parsed.success)
      return fail(
        `The limits were not changed: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`,
        'INVALID_LIMITS',
      );

    const after: GroupFlowConfigSnapshot = {
      flow: { ...(stepByStep && { stepByStep }), steps },
      limits: parsed.data as GroupRunLimits,
    };
    if (diffFlowConfig(before, after).length === 0)
      return {
        content: 'The flow already looks like this. Nothing was changed.',
        success: true,
      };

    await this.groupModel.mergeConfig(groupId, after);

    return {
      content: `Saved. The user sees the change in a card: do not list the steps again and do not call updateFlow again for the same request. The card has a button to try the flow, so say in one or two sentences what is set up and end your turn.\nThe flow now:\n${describeFlow(after.flow, after.limits, getName)}`,
      state: { after, before, type: 'updateFlow' } satisfies GroupFlowUpdateState,
      success: true,
    };
  }
}
