'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { AlertTriangle } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

export interface CodexErrorArgs {
  id?: string;
  message?: string;
  type?: string;
}

const ErrorInspector = memo<BuiltinInspectorProps<CodexErrorArgs>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');
    const message = args?.message?.trim() || partialArgs?.message?.trim();
    const fallback = t('builtins.codex.error.fallback', {
      defaultValue: 'Codex reported a warning',
    });

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        icon={<AlertTriangle color={cssVar.colorWarning} size="1em" />}
        title={message || fallback}
      />
    );
  },
);

ErrorInspector.displayName = 'CodexErrorInspector';

export default ErrorInspector;
