'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdateGroupPromptParams, UpdateGroupPromptState } from '../../../types';

export const UpdateGroupPromptInspector = memo<
  BuiltinInspectorProps<UpdateGroupPromptParams, UpdateGroupPromptState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const prompt = args?.prompt || partialArgs?.prompt;

  // Calculate length difference
  const lengthDiff = useMemo(() => {
    if (!pluginState) return null;

    const newLength = pluginState.newPrompt?.length ?? 0;
    const prevLength = pluginState.previousPrompt?.length ?? 0;
    return newLength - prevLength;
  }, [pluginState]);

  const active = isArgumentsStreaming || isLoading;
  const streamingLength = prompt?.length ?? 0;

  return (
    <InspectorRow
      active={active}
      title={t('builtins.builtin-group-agent-builder.apiName.updateGroupPrompt')}
      meta={
        active
          ? streamingLength > 0 && t('builtins.inspector.chars', { count: streamingLength })
          : !!lengthDiff &&
            `${lengthDiff > 0 ? '+' : ''}${t('builtins.inspector.chars', { count: lengthDiff })}`
      }
    />
  );
});

UpdateGroupPromptInspector.displayName = 'UpdateGroupPromptInspector';

export default UpdateGroupPromptInspector;
