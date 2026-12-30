import type { FlowRun } from '@lobechat/builtin-tool-group-management';
import { Tag } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

/** Colour and words for how a run stands. */
const TONE = {
  confirm: 'gold',
  cost: 'gold',
  duration: 'gold',
  error: 'red',
  rejected: 'gold',
  stepByStep: 'gold',
  unclear: 'gold',
} as const;

export const RunStatusTag = memo<{ run: FlowRun }>(({ run }) => {
  const { t } = useTranslation('agentGroup');

  if (run.status === 'running') return <Tag color={'blue'}>{t('flow.run.running')}</Tag>;
  if (run.status === 'completed') return <Tag color={'green'}>{t('flow.run.completed')}</Tag>;
  if (run.status === 'waiting' && run.hold)
    return <Tag color={TONE[run.hold]}>{t(`flow.run.hold.${run.hold}`)}</Tag>;
  return <Tag>{t('flow.run.stopped')}</Tag>;
});

RunStatusTag.displayName = 'RunStatusTag';
