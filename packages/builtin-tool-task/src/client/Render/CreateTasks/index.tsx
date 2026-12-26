'use client';

import { ToolResult, ToolResultList } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveTaskOpenTarget } from '../../../taskRef';
import type { CreateTaskParams, CreateTasksParams, CreateTasksState } from '../../../types';
import { TaskRow } from '../shared';

export const CreateTasksRender = memo<BuiltinRenderProps<CreateTasksParams, CreateTasksState>>(
  ({ args, pluginState }) => {
    const { t } = useTranslation('plugin');

    const items: Pick<CreateTaskParams, 'instruction' | 'name'>[] = args?.tasks ?? [];
    const results = pluginState?.results ?? [];
    const rows = items.length > 0 ? items : results.map(({ name }) => ({ instruction: '', name }));
    if (rows.length === 0) return null;

    return (
      <ToolResult>
        <ToolResultList>
          {rows.map(({ instruction, name }, index) => {
            const result = results[index];

            return (
              <TaskRow
                description={instruction}
                error={result?.success === false && (result.error || t('toolResult.failed'))}
                identifier={result?.identifier}
                key={`${index}-${name}`}
                name={name}
                target={resolveTaskOpenTarget(result)}
              />
            );
          })}
        </ToolResultList>
      </ToolResult>
    );
  },
);

CreateTasksRender.displayName = 'CreateTasksRender';

export default CreateTasksRender;
