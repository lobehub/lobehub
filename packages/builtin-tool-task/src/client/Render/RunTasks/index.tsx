'use client';

import { ToolResult, ToolResultList } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveTaskOpenTarget } from '../../../taskRef';
import type { RunTasksItemResult, RunTasksParams, RunTasksState } from '../../../types';
import { TaskRow } from '../shared';

export const RunTasksRender = memo<BuiltinRenderProps<RunTasksParams, RunTasksState>>(
  ({ args, pluginState }) => {
    const { t } = useTranslation('plugin');

    const results: (Pick<RunTasksItemResult, 'identifier'> & Partial<RunTasksItemResult>)[] =
      pluginState?.results?.length
        ? pluginState.results
        : (args?.identifiers ?? []).map((identifier) => ({ identifier }));
    if (results.length === 0) return null;

    return (
      <ToolResult>
        <ToolResultList>
          {results.map((result, index) => (
            <TaskRow
              error={result.success === false && (result.error || t('toolResult.failed'))}
              identifier={result.identifier}
              key={`${index}-${result.identifier}`}
              target={resolveTaskOpenTarget(result)}
            />
          ))}
        </ToolResultList>
      </ToolResult>
    );
  },
);

RunTasksRender.displayName = 'RunTasksRender';

export default RunTasksRender;
