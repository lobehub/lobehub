'use client';

import { ToolResult, ToolResultFields, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ExecuteTaskParams, ExecuteTaskState } from '../../../types';

/** What the member was asked to do. */
const ExecuteTaskRender = memo<BuiltinRenderProps<ExecuteTaskParams, ExecuteTaskState>>(
  ({ args }) => {
    const { t } = useTranslation('tool');
    if (!args?.instruction) return null;

    return (
      <ToolResult>
        <ToolResultText>{args.instruction}</ToolResultText>
        <ToolResultFields
          items={[
            {
              label: t('agentGroupManagement.executeTask.intervention.timeout'),
              value:
                !!args.timeout &&
                `${Math.round(args.timeout / 60_000)} ${t('agentGroupManagement.executeTask.intervention.timeoutUnit')}`,
            },
          ]}
        />
      </ToolResult>
    );
  },
);

ExecuteTaskRender.displayName = 'ExecuteTaskRender';

export default ExecuteTaskRender;
