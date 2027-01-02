'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListUserMemoriesParams, ListUserMemoriesState } from '../../../types';

const LAYER_LABEL_KEYS = {
  activity: 'builtins.builtin-user-memory.render.activities',
  context: 'builtins.builtin-user-memory.render.contexts',
  identity: 'builtins.builtin-user-memory.render.identities',
  preference: 'builtins.builtin-user-memory.render.preferences',
} as const;

export const ListUserMemoriesInspector = memo<
  BuiltinInspectorProps<ListUserMemoriesParams, ListUserMemoriesState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const layer = pluginState?.layer ?? args?.layer ?? partialArgs?.layer;
  const layerKey = layer && layer in LAYER_LABEL_KEYS ? LAYER_LABEL_KEYS[layer] : undefined;
  const layerLabel = layerKey ? t(layerKey) : layer;
  const page = pluginState?.page ?? args?.page ?? partialArgs?.page;
  const subject = layerLabel && page && page > 1 ? `${layerLabel} · #${page}` : layerLabel;

  const resultCount = pluginState?.resultCount ?? pluginState?.items?.length ?? 0;
  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      subject={subject}
      title={t('builtins.builtin-user-memory.apiName.listUserMemories')}
      meta={
        !active &&
        pluginState &&
        (resultCount > 0
          ? t('builtins.inspector.results', { count: resultCount })
          : t('builtins.builtin-user-memory.inspector.noResults'))
      }
    />
  );
});

ListUserMemoriesInspector.displayName = 'ListUserMemoriesInspector';

export default ListUserMemoriesInspector;
