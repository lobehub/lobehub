'use client';

import { ToolResult, ToolResultList, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Tag } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveTaskOpenTarget } from '../../../taskRef';
import type { RunTaskParams, RunTaskState } from '../../../types';
import { TaskRow } from '../shared';

export const RunTaskRender = memo<BuiltinRenderProps<RunTaskParams, RunTaskState>>(
  ({ args, pluginState }) => {
    const { t } = useTranslation('plugin');

    return (
      <ToolResult>
        <ToolResultList>
          <TaskRow
            identifier={pluginState?.identifier ?? args?.identifier}
            target={resolveTaskOpenTarget(pluginState, args)}
            tags={
              args?.continueTopicId && (
                <Tag size={'small'}>{t('builtins.lobe-task.run.continueTopic')}</Tag>
              )
            }
          />
        </ToolResultList>
        {args?.prompt && <ToolResultText>{args.prompt}</ToolResultText>}
      </ToolResult>
    );
  },
);

RunTaskRender.displayName = 'RunTaskRender';

export default RunTaskRender;
