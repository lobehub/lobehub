'use client';

import {
  TOOL_RESULT_FOLD_MAX_HEIGHT,
  ToolResult,
  ToolResultList,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { BatchCreateAgentsParams } from '../../../types';
import { AgentRow } from '../../components/AgentRow';

export const BatchCreateAgentsStreaming = memo<BuiltinStreamingProps<BatchCreateAgentsParams>>(
  ({ args }) => {
    // A name is the first thing worth showing of an agent.
    const agents = args?.agents?.filter((agent) => agent?.title);
    if (!agents?.length) return null;

    return (
      <ToolResult>
        <ToolResultList maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}>
          {agents.map((agent, index) => (
            <AgentRow animated {...agent} key={index} />
          ))}
        </ToolResultList>
      </ToolResult>
    );
  },
);

BatchCreateAgentsStreaming.displayName = 'BatchCreateAgentsStreaming';

export default BatchCreateAgentsStreaming;
