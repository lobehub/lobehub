'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { BatchCreateAgentsParams, BatchCreateAgentsState } from '../../../types';

export const BatchCreateAgentsInspector = memo<
  BuiltinInspectorProps<BatchCreateAgentsParams, BatchCreateAgentsState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const agents = args?.agents || partialArgs?.agents;

  const active = isArgumentsStreaming || isLoading;
  const count = agents?.length ?? 0;
  const successCount = pluginState?.successCount;
  const partlyFailed = !active && successCount !== undefined && successCount < count;

  return (
    <InspectorRow
      active={active}
      error={partlyFailed && `${successCount}/${count}`}
      meta={count > 0 && `${count} ${t('builtins.builtin-group-agent-builder.inspector.agents')}`}
      title={t('builtins.builtin-group-agent-builder.apiName.batchCreateAgents')}
      subject={agents
        ?.map((agent) => agent.title)
        .filter(Boolean)
        .join(', ')}
    />
  );
});

BatchCreateAgentsInspector.displayName = 'BatchCreateAgentsInspector';

export default BatchCreateAgentsInspector;
