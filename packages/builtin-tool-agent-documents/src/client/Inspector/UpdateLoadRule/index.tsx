'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdateLoadRuleArgs, UpdateLoadRuleState } from '../../../types';
import { formatDocumentId } from '../formatDocumentId';

export const UpdateLoadRuleInspector = memo<
  BuiltinInspectorProps<UpdateLoadRuleArgs, UpdateLoadRuleState>
>(({ args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const id = args?.id || partialArgs?.id;
  const ruleType = args?.rule?.rule || partialArgs?.rule?.rule || pluginState?.rule?.rule;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      meta={ruleType}
      subject={formatDocumentId(id)}
      title={t('builtins.lobe-agent-documents.apiName.updateLoadRule')}
    />
  );
});

UpdateLoadRuleInspector.displayName = 'UpdateLoadRuleInspector';

export default UpdateLoadRuleInspector;
