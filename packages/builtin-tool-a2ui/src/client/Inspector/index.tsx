'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  A2uiApiName,
  type ReadCardDocsParams,
  type RenderUIParams,
  type RenderUIState,
} from '../../types';

export const RenderUIInspector = memo<BuiltinInspectorProps<RenderUIParams, RenderUIState>>(
  ({ isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');
    const title = pluginState?.surface?.title;
    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={title}
        title={t('builtins.lobe-a2ui.apiName.renderUI')}
      />
    );
  },
);

RenderUIInspector.displayName = 'A2uiRenderUIInspector';

export const ReadCardDocsInspector = memo<BuiltinInspectorProps<ReadCardDocsParams>>(
  ({ args, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');
    const names = Array.isArray(args?.components) ? args.components.join(', ') : '';
    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={names}
        title={t('builtins.lobe-a2ui.apiName.readCardDocs')}
      />
    );
  },
);

ReadCardDocsInspector.displayName = 'A2uiReadCardDocsInspector';

export const A2uiInspectors: Record<string, BuiltinInspector> = {
  [A2uiApiName.readCardDocs]: ReadCardDocsInspector as BuiltinInspector,
  [A2uiApiName.renderUI]: RenderUIInspector as BuiltinInspector,
};
