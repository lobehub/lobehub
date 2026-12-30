'use client';

import { ToolResult, ToolResultList, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Tag } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveTaskOpenTarget } from '../../../taskRef';
import type { SetTaskVerifyParams, SetTaskVerifyState } from '../../../types';
import { TaskRow } from '../shared';

export const SetTaskVerifyRender = memo<
  BuiltinRenderProps<SetTaskVerifyParams, SetTaskVerifyState>
>(({ args, pluginState }) => {
  const { t } = useTranslation('plugin');
  const enabled = pluginState?.enabled ?? args?.enabled;

  return (
    <ToolResult>
      <ToolResultList>
        <TaskRow
          identifier={pluginState?.identifier ?? args?.identifier}
          target={resolveTaskOpenTarget(pluginState, args)}
          tags={
            typeof enabled === 'boolean' && (
              <Tag size={'small'}>
                {t(enabled ? 'builtins.lobe-task.verify.on' : 'builtins.lobe-task.verify.off')}
              </Tag>
            )
          }
        />
      </ToolResultList>
      {args?.requirement && <ToolResultText>{args.requirement}</ToolResultText>}
    </ToolResult>
  );
});

SetTaskVerifyRender.displayName = 'SetTaskVerifyRender';

export default SetTaskVerifyRender;
