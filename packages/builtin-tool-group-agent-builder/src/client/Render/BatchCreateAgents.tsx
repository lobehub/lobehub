'use client';

import {
  TOOL_RESULT_FOLD_MAX_HEIGHT,
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { BatchCreateAgentsParams, BatchCreateAgentsState } from '../../types';
import { AgentRow } from '../components/AgentRow';

const BatchCreateAgentsRender = memo<
  BuiltinRenderProps<BatchCreateAgentsParams, BatchCreateAgentsState>
>(({ args, pluginState }) => {
  const { t } = useTranslation('plugin');
  const agents = pluginState?.agents ?? [];
  const definitions = args?.agents ?? [];

  return (
    <ToolResult>
      {agents.length === 0 ? (
        <ToolResultEmpty>
          {t('builtins.builtin-group-agent-builder.inspector.noResults')}
        </ToolResultEmpty>
      ) : (
        <ToolResultList maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}>
          {agents.map(({ agentId, success, title }, index) => (
            <AgentRow
              {...definitions[index]}
              error={success === false && t('toolResult.failed')}
              key={agentId || index}
              title={title}
            />
          ))}
        </ToolResultList>
      )}
    </ToolResult>
  );
});

BatchCreateAgentsRender.displayName = 'BatchCreateAgentsRender';

export default BatchCreateAgentsRender;
