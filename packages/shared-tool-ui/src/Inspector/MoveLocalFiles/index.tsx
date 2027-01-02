'use client';

import type { MoveFilesState } from '@lobechat/tool-runtime';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { InspectorRow } from '../../components/InspectorRow';

interface MoveFilesArgs {
  items?: Array<{ newPath?: string; oldPath?: string }>;
  operations?: Array<{ destination?: string; source?: string }>;
}

export const createMoveLocalFilesInspector = (translationKey: string) => {
  const Inspector = memo<BuiltinInspectorProps<MoveFilesArgs, MoveFilesState>>(
    ({ args, partialArgs, isArgumentsStreaming, pluginState, isLoading }) => {
      const { t } = useTranslation('plugin');

      const sourceArgs = args || partialArgs || {};
      const itemsCount = sourceArgs.operations?.length ?? sourceArgs.items?.length ?? 0;

      const totalCount = pluginState?.totalCount ?? itemsCount;
      const successCount = pluginState?.successCount;
      const active = isArgumentsStreaming || isLoading;
      const partlyFailed = !active && successCount !== undefined && successCount < totalCount;

      return (
        <InspectorRow
          active={active}
          error={partlyFailed && `${successCount}/${totalCount}`}
          subject={totalCount > 0 && t('builtins.inspector.items', { count: totalCount })}
          title={t(translationKey as any)}
        />
      );
    },
  );
  Inspector.displayName = 'MoveLocalFilesInspector';
  return Inspector;
};
