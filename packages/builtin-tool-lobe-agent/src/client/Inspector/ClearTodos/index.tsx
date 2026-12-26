'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ClearTodosParams, ClearTodosState } from '../../../types';

export const ClearTodosInspector = memo<BuiltinInspectorProps<ClearTodosParams, ClearTodosState>>(
  ({ args, partialArgs, isArgumentsStreaming }) => {
    const { t } = useTranslation('plugin');

    const mode = args?.mode || partialArgs?.mode;

    return (
      <InspectorRow
        active={isArgumentsStreaming}
        title={t('builtins.lobe-agent.apiName.clearTodos')}
        subject={
          mode &&
          t(
            mode === 'all'
              ? 'builtins.lobe-agent.apiName.clearTodos.modeAll'
              : 'builtins.lobe-agent.apiName.clearTodos.modeCompleted',
          )
        }
      />
    );
  },
);

ClearTodosInspector.displayName = 'ClearTodosInspector';

export default ClearTodosInspector;
