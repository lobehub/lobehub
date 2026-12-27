'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { VentCategory, VentParams, VentState } from '../../../types';

const CATEGORY_LABEL_KEYS = {
  doc_conflict: 'builtins.lobe-agent.apiName.vent.category.doc_conflict',
  env_limitation: 'builtins.lobe-agent.apiName.vent.category.env_limitation',
  missing_tool: 'builtins.lobe-agent.apiName.vent.category.missing_tool',
  other: 'builtins.lobe-agent.apiName.vent.category.other',
  platform_bug: 'builtins.lobe-agent.apiName.vent.category.platform_bug',
  schema_mismatch: 'builtins.lobe-agent.apiName.vent.category.schema_mismatch',
} as const satisfies Record<VentCategory, string>;

const getTitleKey = (category?: VentCategory) =>
  category ? CATEGORY_LABEL_KEYS[category] : ('builtins.lobe-agent.apiName.vent' as const);

export const VentInspector = memo<BuiltinInspectorProps<VentParams, VentState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const data = args ?? partialArgs;
    const summary = data?.summary;
    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={summary}
        title={t(getTitleKey(data?.category))}
        meta={
          !isArgumentsStreaming &&
          !isLoading &&
          pluginState &&
          !pluginState.recorded &&
          t('builtins.lobe-agent.apiName.vent.rejected')
        }
      />
    );
  },
);

VentInspector.displayName = 'VentInspector';

export default VentInspector;
