'use client';

import { isManagedCloudDevice } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import { useDeviceList } from '@/store/device';

import CodexLoginCard from './CodexLoginCard';
import { useCodexLoginControl } from './useCodexLoginControl';

/**
 * The Codex login as a card of its own. Hidden for someone who has neither a login nor a cloud
 * machine to use it on.
 */
const CodexLoginRow = () => {
  const { t } = useTranslation('chat');
  const login = useCodexLoginControl();
  const { data: devices } = useDeviceList();

  if (!login || (!login.hasAccount && !devices?.some(isManagedCloudDevice))) return null;

  return (
    <CodexLoginCard
      actions={login.actions}
      description={login.description}
      title={t('codexLogin.row.title')}
    />
  );
};

export default CodexLoginRow;
