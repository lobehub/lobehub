'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdateGroupParams, UpdateGroupState } from '../../../types';

export const UpdateGroupInspector = memo<
  BuiltinInspectorProps<UpdateGroupParams, UpdateGroupState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const config = args?.config || partialArgs?.config;
  const meta = args?.meta || partialArgs?.meta;

  // Build display text from updated fields
  const displayText = useMemo(() => {
    const fields: string[] = [];
    // Config fields
    if (config?.openingMessage !== undefined) {
      fields.push(t('builtins.builtin-group-agent-builder.inspector.openingMessage'));
    }
    if (config?.openingQuestions !== undefined) {
      fields.push(t('builtins.builtin-group-agent-builder.inspector.openingQuestions'));
    }
    // Meta fields
    if (meta?.title !== undefined) {
      fields.push(t('builtins.builtin-group-agent-builder.inspector.title'));
    }
    if (meta?.description !== undefined) {
      fields.push(t('builtins.builtin-group-agent-builder.inspector.description'));
    }
    if (meta?.avatar !== undefined) {
      fields.push(t('builtins.builtin-group-agent-builder.inspector.avatar'));
    }
    if (meta?.backgroundColor !== undefined) {
      fields.push(t('builtins.builtin-group-agent-builder.inspector.backgroundColor'));
    }
    return fields.length > 0 ? fields.join(', ') : '';
  }, [config, meta, t]);

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={displayText}
      title={t('builtins.builtin-group-agent-builder.apiName.updateGroup')}
    />
  );
});

UpdateGroupInspector.displayName = 'UpdateGroupInspector';

export default UpdateGroupInspector;
