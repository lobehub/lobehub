'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

const ProposedPlanInspector = memo<BuiltinInspectorProps>(({ isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');
  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      title={t('builtins.codex.apiName.proposed_plan', { defaultValue: 'Plan' })}
    />
  );
});

ProposedPlanInspector.displayName = 'CodexProposedPlanInspector';

export default ProposedPlanInspector;
