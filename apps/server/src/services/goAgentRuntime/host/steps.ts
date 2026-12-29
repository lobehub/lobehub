import type { AgentRunLineage, AgentState } from '@lobechat/agent-runtime';
import type { StepCompleted } from '@lobechat/proto/agent-runtime/host';
import type { TurnScope } from '@lobechat/proto/agent-runtime/input';
import type { SerializedAgentHook } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import { createStreamEventManager } from '@/server/modules/AgentRuntime/factory';
import { sanitizeGatewayEventData } from '@/server/modules/AgentRuntime/gatewayVisitorRedaction';
import { publishSubAgentProgress } from '@/server/services/agentRuntime/AgentRuntimeService/subAgentBridge';
import {
  type AgentHook,
  type AgentHookEvent,
  hookDispatcher,
} from '@/server/services/agentRuntime/hooks';
import { getServerHooks } from '@/server/services/agentRuntime/hooks/serverHooks';
import type { buildStepPresentation } from '@/server/services/agentRuntime/stepPresentation';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import type { HostOperation } from './operation';
import { includesVisitor, operationState, turnState } from './turnState';

type Presentation = ReturnType<typeof buildStepPresentation>['presentation'];

/** `StepCompleted.presentation_json`. */
type StepReport = Presentation &
  Pick<AgentHookEvent, 'elapsedMs' | 'lastLLMContent' | 'lastToolsCalling' | 'toolCalls'> & {
    model: string;
    /** Calls the model asked for in the whole run. `toolCalls` counts those that ran. */
    totalToolCalls: number;
  };

/**
 * `StartRequest.step_events`. The hooks have to be registered in this process
 * under the ID of the turn, and those with a webhook kept in `metadata._hooks`.
 */
export const wantsStepEvents = (
  hooks: Pick<AgentHook, 'type'>[] | undefined,
  lineage?: AgentRunLineage,
) =>
  !!lineage?.progressAnchor ||
  [...(hooks ?? []), ...getServerHooks()].some(({ type }) => type === 'afterStep');

/** Only a handler in this process reads the state, a webhook never gets it. */
async function finalState(
  db: LobeChatDatabase,
  operation: HostOperation,
  scope: TurnScope,
  report: StepReport,
  status: string,
): Promise<AgentState> {
  const state = hookDispatcher.hasHooks(operation.id)
    ? await turnState(db, operation, scope)
    : operationState(operation, scope);
  const { toolCalls, totalCost, totalInputTokens, totalOutputTokens, totalSteps, totalTokens } =
    report;
  // The row may be older than the step.
  return {
    ...state,
    cost: { ...state.cost, total: totalCost },
    llmCalls: totalSteps,
    modelRuntimeConfig: { ...state.modelRuntimeConfig, model: report.model },
    status,
    usage: {
      ...state.usage,
      llm: {
        ...state.usage?.llm,
        apiCalls: totalSteps,
        tokens: { input: totalInputTokens, output: totalOutputTokens, total: totalTokens },
      },
      tools: { ...state.usage?.tools, totalCalls: toolCalls },
    },
  } as AgentState;
}

/**
 * The parent is parked and nobody publishes for it. The stream manager cannot
 * tell that a turn of Go has a visitor, so what they may not see goes here.
 */
const publishProgress = (visitor: boolean, state: AgentState, stepIndex: number) =>
  publishSubAgentProgress(
    {
      streamManager: {
        publishStreamEvent: (id: string, event: { data?: unknown; type: string }) =>
          createStreamEventManager().publishStreamEvent(id, {
            ...event,
            data: sanitizeGatewayEventData(event.data, visitor, event.type),
          } as never),
      },
    } as never,
    state,
    stepIndex,
  );

/** What the previous engine told about a step. None of it can hold up the turn. */
export async function announceStep(
  db: LobeChatDatabase,
  operation: HostOperation,
  scope: TurnScope,
  { presentationJson, shouldContinue, status, stepIndex }: StepCompleted,
) {
  try {
    const report = JSON.parse(presentationJson) as StepReport;
    const state = await finalState(db, operation, scope, report, status);
    await publishProgress(includesVisitor(operation, scope), state, stepIndex);
    const event: AgentHookEvent = {
      agentId: operation.agentId ?? '',
      content: report.content,
      elapsedMs: report.elapsedMs,
      executionTimeMs: report.executionTimeMs,
      finalState: state,
      lastLLMContent: report.lastLLMContent,
      lastToolsCalling: report.lastToolsCalling,
      operationId: operation.id,
      reasoning: report.reasoning,
      shouldContinue,
      status,
      stepCost: report.stepCost,
      stepIndex,
      stepType: report.stepType,
      steps: report.totalSteps,
      thinking: report.thinking,
      toolCalls: report.toolCalls,
      toolsCalling: report.toolsCalling,
      toolsResult: report.toolsResult,
      topicId: operation.topicId ?? undefined,
      totalCost: report.totalCost,
      totalInputTokens: report.totalInputTokens,
      totalOutputTokens: report.totalOutputTokens,
      totalSteps: report.totalSteps,
      totalTokens: report.totalTokens,
      totalToolCalls: report.totalToolCalls,
      userId: operation.userId,
    };
    await hookDispatcher.dispatch(
      operation.id,
      'afterStep',
      event,
      operation.metadata?._hooks as SerializedAgentHook[] | undefined,
    );
  } catch (error) {
    turnLog.error('A step could not be announced', { error, operationId: operation.id });
  }
}
