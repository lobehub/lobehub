import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import type { GoalSupervisorApiName } from '../supervisor';

const inspector = (api: keyof typeof GoalSupervisorApiName): BuiltinInspector =>
  function SupervisorInspector({ isArgumentsStreaming, isLoading }) {
    const { t } = useTranslation('plugin');
    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        title={t(`builtins.builtin-goal-supervisor.apiName.${api}`)}
      />
    );
  };

export const GoalSupervisorInspectors = {
  inspectGoal: inspector('inspectGoal'),
  inspectTask: inspector('inspectTask'),
  readArtifact: inspector('readArtifact'),
  resolveInterruption: inspector('resolveInterruption'),
};
