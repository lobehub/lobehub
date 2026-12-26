'use client';

import { priorityLabel } from '@lobechat/prompts';
import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListTasksParams, ListTasksState } from '../../../types';

export const ListTasksInspector = memo<BuiltinInspectorProps<ListTasksParams, ListTasksState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');
    const { t: tChat } = useTranslation('chat');

    const filters = args || partialArgs || {};
    const total = pluginState?.total;
    const count = pluginState?.count;

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={filters.parentIdentifier}
        title={t('builtins.lobe-task.apiName.listTasks')}
        meta={[
          filters.statuses
            ?.map((status) => tChat(`taskDetail.status.${status}` as any, { defaultValue: status }))
            .join(', '),
          filters.priorities?.map((priority) => priorityLabel(priority)).join(', '),
          typeof count === 'number' &&
            (typeof total === 'number' && total !== count
              ? `${count}/${total}`
              : t('builtins.inspector.items', { count })),
        ]}
      />
    );
  },
);

ListTasksInspector.displayName = 'ListTasksInspector';

export default ListTasksInspector;
