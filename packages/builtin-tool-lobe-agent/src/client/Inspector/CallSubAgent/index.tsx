'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CallSubAgentParams, CallSubAgentState } from '../../../types';
import { SubAgentStats } from '../../components/SubAgentStats';

/**
 * Collapsed row for lobe-agent's `callSubAgent`. Mirrors the Claude Code Agent
 * tool: "Call SubAgent" + the description,
 * with a compact stats tail (tool count · model · tokens) that ticks up live
 * while the sub-agent runs and settles on the persisted totals when it finishes.
 */
export const CallSubAgentInspector = memo<
  BuiltinInspectorProps<CallSubAgentParams, CallSubAgentState>
>(({ args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const description = (args?.description || partialArgs?.description)?.trim();
  // A background call finishes its tool step at once, so `isLoading` drops
  // while the sub-agent is still working.
  const runningInBackground = pluginState?.background === true && pluginState.status === 'pending';
  const isShiny = isArgumentsStreaming || isLoading || runningInBackground;

  // The completion bridge writes the authoritative stats flat onto pluginState at
  // the end of the run; until then `progress` holds the live totals streamed off
  // the running sub-agent. Prefer the flat ones so the tail never regresses to a
  // stale live sample once the run is done.
  const hasFinalStats =
    pluginState?.totalTokens !== undefined || pluginState?.totalToolCalls !== undefined;
  const stats = hasFinalStats ? pluginState : pluginState?.progress;

  return (
    <InspectorRow
      active={isShiny}
      subject={description}
      title={t('builtins.lobe-agent.apiName.callSubAgent')}
      meta={[
        runningInBackground && t('builtins.lobe-agent.subAgent.backgroundRunning'),
        stats && (
          <SubAgentStats
            key="stats"
            model={stats.model}
            totalTokens={stats.totalTokens}
            totalToolCalls={stats.totalToolCalls}
          />
        ),
      ]}
    />
  );
});

CallSubAgentInspector.displayName = 'CallSubAgentInspector';

export default CallSubAgentInspector;
