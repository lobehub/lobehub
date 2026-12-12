import type {
  ContextBuilder,
  ContextBuildInput,
  ContextBuildOutput,
} from '@lobechat/agent-runtime';
import { tryCountRequestPayloadTokens } from '@lobechat/context-engine';

import { revokedContextSources } from '@/server/services/contextReplay';
import { reportContextHistoryInvalidated } from '@/server/services/contextReplay/telemetry';
import { createPhaseTimer } from '@/server/utils/phaseTimer';

import type { RuntimeExecutorContext } from '../context';
import { buildServerCallLlmContext } from './serverCallLlmContextBuilder';
import { resolveServerCallLlmTooling } from './serverCallLlmTooling';

/**
 * Context builds slower than this log their phases. The build runs before the
 * LLM request and its cost grows with the conversation, so a slow one blocks
 * the process on every step of a long run.
 */
export const SLOW_CONTEXT_BUILD_LOG_MS = 1000;

export class ServerContextBuilder implements ContextBuilder {
  constructor(private readonly ctx: RuntimeExecutorContext) {}

  async build(input: ContextBuildInput): Promise<ContextBuildOutput> {
    const timer = createPhaseTimer();
    const tooling = resolveServerCallLlmTooling(
      this.ctx,
      input.state,
      input.payload.allowedToolNames,
    );
    const buildStartedAt = performance.now();
    const result = await buildServerCallLlmContext({
      ctx: this.ctx,
      contextReplay: input.contextReplay,
      llmPayload: input.payload,
      model: input.model,
      provider: input.provider,
      state: input.state,
      timer,
      tooling,
    });
    const buildMs = Math.round(performance.now() - buildStartedAt);

    // The attempt ships these messages and `resolved.tools` as-is.
    const contextAccounting = await timer.time('countTokens', () =>
      tryCountRequestPayloadTokens({
        messages: result.processedMessages,
        tools: tooling.resolved.tools,
      }),
    );

    const totalMs = buildMs + (timer.phases.countTokens ?? 0);
    if (totalMs >= SLOW_CONTEXT_BUILD_LOG_MS) {
      console.warn(
        '[%s][%d] slow context build: total=%dms build=%dms %s messages=%d tokens=%s',
        this.ctx.operationId,
        this.ctx.stepIndex,
        totalMs,
        buildMs,
        timer.format(),
        result.processedMessages.length,
        contextAccounting?.total ?? 'unknown',
      );
    }

    return {
      ...(result.contextReplaySnapshot && {
        beforeDispatch: async () => {
          const topicId = this.ctx.topicId ?? input.state.origin?.topicId;
          const revoked = await revokedContextSources(
            {
              db: this.ctx.serverDB,
              userId: this.ctx.userId!,
              workspaceId: this.ctx.workspaceId,
              agentId: input.state.origin?.editingAgentId ?? input.state.origin?.agentId,
              shareVisitor:
                input.state.principal?.actor?.shareVisitor ?? this.ctx.agentShareVisitor,
              topicId,
            },
            result.contextReplaySnapshot!.sourceIds,
          );
          if (revoked.length) {
            reportContextHistoryInvalidated({
              operationId: this.ctx.operationId,
              outcome: 'aborted',
              path: 'dispatch',
              revokedSources: revoked,
              stepIndex: this.ctx.stepIndex,
              topicId,
              userId: this.ctx.userId!,
              workspaceId: this.ctx.workspaceId,
            });
            throw new Error('Context source access revoked before dispatch');
          }
        },
      }),
      contextAccounting,
      messages: result.processedMessages,
      contextReplaySnapshot: result.contextReplaySnapshot,
      getToolActivationContext: result.getToolActivationContext,
      modelParameters: {
        ...result.resolvedExtendParams,
        ...(typeof result.stream === 'boolean' && { stream: result.stream }),
      },
      preserveThinking: result.preserveThinkingForPayload,
      replayAssistantReasoning: result.shouldReplayAssistantReasoning,
      resolvedTools: tooling.resolved,
    };
  }
}
