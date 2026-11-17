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
  // The stored mode after the call wins: a maxTokens-only update leaves a
  // progressive document progressive, and the card should say so.
  const loadMode = pluginState?.policyLoad || args?.rule?.mode || partialArgs?.rule?.mode;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={formatDocumentId(id)}
      title={t('builtins.lobe-agent-documents.apiName.updateLoadRule')}
      meta={[
        loadMode && t(`builtins.lobe-agent-documents.inspector.loadMode.${loadMode}`),
        ruleType,
      ]}
    />
  );
});

UpdateLoadRuleInspector.displayName = 'UpdateLoadRuleInspector';

export default UpdateLoadRuleInspector;
