'use client';

import type { GrepContentState } from '@lobechat/tool-runtime';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { InspectorRow } from '../../components/InspectorRow';

interface GrepContentArgs {
  directory?: string;
  path?: string;
  pattern?: string;
}

interface CreateGrepContentInspectorOptions {
  noResultsKey: string;
  translationKey: string;
}

export const createGrepContentInspector = ({
  translationKey,
  noResultsKey,
}: CreateGrepContentInspectorOptions) => {
  const Inspector = memo<BuiltinInspectorProps<GrepContentArgs, GrepContentState>>(
    ({ args, partialArgs, isArgumentsStreaming, pluginState, isLoading, result }) => {
      const { t } = useTranslation('plugin');

      const pattern = args?.pattern || partialArgs?.pattern || '';

      const active = isArgumentsStreaming || isLoading;
      const resultCount = pluginState?.totalMatches;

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
            typeof resultCount === 'number' &&
            (resultCount > 0
              ? t('builtins.inspector.results', { count: resultCount })
              : t(noResultsKey as any))
          }
        />
      );
    },
  );
  Inspector.displayName = 'GrepContentInspector';
  return Inspector;
};
