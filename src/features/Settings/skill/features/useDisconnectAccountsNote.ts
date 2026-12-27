import { useTranslation } from 'react-i18next';

import { useToolStore } from '@/store/tool';
import { connectorSelectors } from '@/store/tool/slices/connector';

/**
 * Extra confirm text for disconnecting an app that has several accounts: a row
 * stands for the app, so nothing on it says that all of them go.
 */
export const useDisconnectAccountsNote = (identifier: string): string | undefined => {
  const { t } = useTranslation('setting');
  const total = useToolStore(
    (s) => connectorSelectors.connectorByIdentifier(identifier)(s)?.links?.length ?? 0,
  );
  return total > 1 ? t('tools.lobehubSkill.disconnectConfirm.allAccounts', { total }) : undefined;
};
