'use client';

import type { GlobFilesState } from '@lobechat/tool-runtime';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { InspectorRow } from '../../components/InspectorRow';

interface GlobFilesArgs {
  directory?: string;
  pattern?: string;
}

export const createGlobLocalFilesInspector = (translationKey: string) => {
  const Inspector = memo<BuiltinInspectorProps<GlobFilesArgs, GlobFilesState>>(
    ({ args, partialArgs, isArgumentsStreaming, pluginState, isLoading, result }) => {
      const { t } = useTranslation('plugin');

      const pattern = args?.pattern || partialArgs?.pattern || '';

      const active = isArgumentsStreaming || isLoading;

      return (
        <InspectorRow
          active={active}
          code={true}
          subject={pattern}
          title={t(translationKey as any)}
          meta={
            !active &&
            // A failed call reports a count of 0, which is not the same as finding nothing.
            !result?.error &&
            typeof pluginState?.totalCount === 'number' &&
            t('builtins.inspector.results', { count: pluginState.totalCount })
          }
        />
      );
    },
  );
  Inspector.displayName = 'GlobLocalFilesInspector';
  return Inspector;
};
