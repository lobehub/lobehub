'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ExecuteCodeState } from '../../../types';

interface ExecuteCodeParams {
  code: string;
  description: string;
  language?: 'javascript' | 'python' | 'typescript';
}

export const ExecuteCodeInspector = memo<
  BuiltinInspectorProps<ExecuteCodeParams, ExecuteCodeState>
>(({ args, partialArgs, isArgumentsStreaming, pluginState, isLoading, result }) => {
  const { t } = useTranslation('plugin');

  const description = args?.description || partialArgs?.description;

  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      error={!active && pluginState?.success === false && !result?.error}
      subject={description}
      title={t('builtins.lobe-cloud-sandbox.apiName.executeCode')}
    />
  );
});

ExecuteCodeInspector.displayName = 'ExecuteCodeInspector';
