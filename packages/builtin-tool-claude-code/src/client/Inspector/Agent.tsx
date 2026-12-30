'use client';

import { AnimatedNumber, InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { Tooltip } from '@lobehub/ui';
import { GroupBotIcon } from '@lobehub/ui/icons';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { threadSelectors } from '@/store/chat/selectors';
import { aggregateSubagentMetrics } from '@/utils/subagentMetrics';

import { type AgentArgs, ClaudeCodeApiName } from '../../types';
import { resolveCCSubagentType } from '../subagentTypes';

const formatTokens = (n: number): string => {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
};

interface SubagentMetrics {
  hasAny: boolean;
  model?: string;
  toolCalls: number;
  totalTokens: number;
}

/**
 * Subagent metrics for the row, derived from the child messages via the shared
 * `aggregateSubagentMetrics` (tool count, SUM of every turn's
 * `usage.totalTokens`, pinned model).
 *
 * Two data sources, ONE rule:
 *  - **Live** (streaming / still hydrated): aggregate the in-memory child
 *    messages from `dbMessagesMap`.
 *  - **Cold-load**: the child messages aren't hydrated, so fall back to the
 *    `thread.metadata.*` totals the server derives in `threadModel.queryByTopicId`
 *    — which runs the SAME aggregation in SQL over the SAME rows, so the two
 *    paths can't diverge.
 */
const useSubagentMetrics = (toolCallId: string | undefined): SubagentMetrics | null =>
  useChatStore((s) => {
    if (!toolCallId) return null;
    const thread = (threadSelectors.currentTopicThreads(s) ?? []).find(
      (t) => t.metadata?.sourceToolCallId === toolCallId,
    );
    if (!thread) return null;

    const live = aggregateSubagentMetrics(threadSelectors.getThreadDbMessages(thread.id)(s));

    // Live values win when the child messages are present; otherwise read the
    // server-derived rollup off `thread.metadata`.
    const toolCalls = live.toolCalls || thread.metadata?.totalToolCalls || 0;
    const totalTokens = live.totalTokens || thread.metadata?.totalTokens || 0;
    const model = live.model || thread.metadata?.model;

    return {
      hasAny: toolCalls > 0 || totalTokens > 0 || !!model,
      model,
      toolCalls,
      totalTokens,
    };
  });

/**
 * CC's subagent-spawn tool. `subagent_type` ("Explore", "general-purpose", ...)
 * is the variant: its icon and name lead the row, so it reads as a subagent
 * dispatch rather than a regular tool. `description` is the 3-5 word title the
 * model writes and is the subject; the full `prompt` is too long for a header.
 *
 * The trailing metrics segment (tool count · tokens) is sourced from the
 * subagent's child thread when one exists. It updates live during streaming so
 * users get a progress sense, and is hydrated from `thread.metadata` after
 * finalize. Model name lives in the tooltip to keep the inline row compact.
 */
export const AgentInspector = memo<BuiltinInspectorProps<AgentArgs>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, toolCallId }) => {
    const { t } = useTranslation('plugin');
    const { t: tChat } = useTranslation('chat');
    const fallbackLabel = t(ClaudeCodeApiName.Agent as any);

    const source = args ?? partialArgs;
    const description = source?.description?.trim();
    const subagentType = source?.subagent_type?.trim();

    const isShiny = isArgumentsStreaming || isLoading;

    const resolved = resolveCCSubagentType(subagentType);
    const AgentIcon = resolved?.icon ?? GroupBotIcon;
    const labelText = resolved?.label ?? fallbackLabel;

    const metrics = useSubagentMetrics(toolCallId);

    const tooltipLines: string[] = [];
    if (metrics?.model) {
      tooltipLines.push(`${tChat('thread.subagentMetrics.modelLabel')}: ${metrics.model}`);
    }
    if (metrics && metrics.toolCalls > 0) {
      tooltipLines.push(
        tChat('thread.subagentMetrics.toolCalls', { count: metrics.toolCalls }) as string,
      );
    }
    if (metrics && metrics.totalTokens > 0) {
      tooltipLines.push(
        tChat('thread.subagentMetrics.tokens', {
          count: metrics.totalTokens.toLocaleString('en-US'),
        }) as string,
      );
    }

    const metricsNode =
      metrics?.hasAny && (metrics.toolCalls > 0 || metrics.totalTokens > 0) ? (
        <Tooltip title={tooltipLines.length > 0 ? tooltipLines.join(' · ') : undefined}>
          <span>
            {metrics.toolCalls > 0 && (
              <span>
                {tChat('thread.subagentMetrics.toolsShort', { count: metrics.toolCalls })}
              </span>
            )}
            {metrics.toolCalls > 0 && metrics.totalTokens > 0 && ' · '}
            {metrics.totalTokens > 0 && (
              <span>
                <AnimatedNumber
                  duration={2000}
                  formatter={formatTokens}
                  value={metrics.totalTokens}
                />
              </span>
            )}
          </span>
        </Tooltip>
      ) : null;

    return (
      <InspectorRow
        active={isShiny}
        icon={<AgentIcon size="1em" />}
        meta={metricsNode}
        subject={description}
        title={labelText}
      />
    );
  },
);

AgentInspector.displayName = 'ClaudeCodeAgentInspector';
