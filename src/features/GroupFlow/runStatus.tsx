import type { FlowRun } from '@lobechat/builtin-tool-group-management';
import { Flexbox, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { FlowStateIcon, runStateOf } from './StepStatusIcon';

/** How a run stands: the glyph everybody knows from the topic list, and a few words. */
export const RunStatus = memo<{ position?: boolean; run: FlowRun }>(({ position, run }) => {
  const { t } = useTranslation('agentGroup');

  const text = run.awaitsApproval
    ? t('flow.run.approval')
    : run.status === 'running'
      ? position && !run.onlyStepId
        ? t('flow.run.position', { number: run.currentIndex + 1, total: run.steps.length })
        : t('flow.run.running')
      : run.status === 'waiting' && run.hold
        ? t(`flow.run.hold.${run.hold}`)
        : run.status === 'completed'
          ? t('flow.run.completed')
          : t('flow.run.stopped');

  return (
    <Flexbox horizontal align={'center'} data-testid={'flow-run-status'} flex={'none'} gap={6}>
      <FlowStateIcon state={runStateOf(run)} />
      <Text fontSize={12} style={{ whiteSpace: 'nowrap' }} type={'secondary'}>
        {text}
      </Text>
    </Flexbox>
  );
});

RunStatus.displayName = 'FlowRunStatus';
