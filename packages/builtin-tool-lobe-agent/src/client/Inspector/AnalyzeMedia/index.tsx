'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { AnalyzeMediaParams, AnalyzeMediaState } from '../../../types';

const getArrayLength = (value?: string[]) => (Array.isArray(value) ? value.length : 0);

export const AnalyzeMediaInspector = memo<
  BuiltinInspectorProps<AnalyzeMediaParams, AnalyzeMediaState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const question = args?.question || partialArgs?.question;
  const mediaCount =
    pluginState?.files?.length ??
    getArrayLength(args?.refs || partialArgs?.refs) +
      getArrayLength(args?.urls || partialArgs?.urls);

  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      subject={question}
      title={t('builtins.lobe-agent.apiName.analyzeMedia')}
      meta={
        !active &&
        mediaCount > 0 &&
        t('builtins.lobe-agent.apiName.analyzeMedia.mediaCount', { count: mediaCount })
      }
    />
  );
});

AnalyzeMediaInspector.displayName = 'AnalyzeMediaInspector';

export default AnalyzeMediaInspector;
