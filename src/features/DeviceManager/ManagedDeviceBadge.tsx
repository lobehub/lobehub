'use client';

import { Icon, Tag, Tooltip } from '@lobehub/ui';
import { CloudIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** Marks a managed cloud device among the machines a user connected themselves. */
const ManagedDeviceBadge = () => {
  const { t } = useTranslation('setting');

  return (
    <Tooltip title={t('devices.managed.badgeTooltip')}>
      <Tag color={'info'} icon={<Icon icon={CloudIcon} />} size={'small'}>
        {t('devices.managed.badge')}
      </Tag>
    </Tooltip>
  );
};

/** Marks a managed cloud device included with a coding plan, matching device pickers. */
export const CodingPlanDeviceBadge = () => {
  const { t } = useTranslation('chat');

  return (
    <Tag color={'purple'} size={'small'} style={{ flex: 'none' }}>
      {t('heteroAgent.executionTarget.codingPlanTag')}
    </Tag>
  );
};

export default ManagedDeviceBadge;
