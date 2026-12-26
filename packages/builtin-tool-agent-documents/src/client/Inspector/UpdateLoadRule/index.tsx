'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdateLoadRuleArgs, UpdateLoadRuleState } from '../../../types';
import { formatDocumentId } from '../formatDocumentId';
import { resolveInspectorLoadMode } from './loadMode';

export const UpdateLoadRuleInspector = memo<
  BuiltinInspectorProps<UpdateLoadRuleArgs, UpdateLoadRuleState>
>(({ args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const id = args?.id || partialArgs?.id;
  const ruleType = args?.rule?.rule || partialArgs?.rule?.rule || pluginState?.rule?.rule;
  const inFlight = isArgumentsStreaming || isLoading;
  const loadMode = resolveInspectorLoadMode({ args, inFlight, partialArgs, pluginState });

  return (
    <InspectorRow
      active={inFlight}
      subject={formatDocumentId(id)}
      title={t('builtins.lobe-agent-documents.apiName.updateLoadRule')}
      meta={[
        loadMode && t(`builtins.lobe-agent-documents.inspector.loadMode.${loadMode}`),
        pluginState?.audience &&
          t(`builtins.lobe-agent-documents.inspector.audience.${pluginState.audience}`),
        ruleType,
      ]}
    />
  );
});

UpdateLoadRuleInspector.displayName = 'UpdateLoadRuleInspector';

export default UpdateLoadRuleInspector;
