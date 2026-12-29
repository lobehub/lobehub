import { toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { openRenameModal } from '@/components/RenameModal';
import { refreshConnectorManagePolicy } from '@/services/connectorManagePolicy';
import { useToolStore } from '@/store/tool';
import {
  type ConnectorLinkSummary,
  connectorSelectors,
  type ConnectorWithTools,
  isConnectorLinkNameConflict,
} from '@/store/tool/slices/connector';

import { formatAccountErrorReason, isPermissionRejection } from './accountFlowError';
import { useAccountFlows } from './useAccountFlows';

/** Server rule: a trimmed name of 1–64 characters, unique within the connector. */
export const MAX_ACCOUNT_NAME_LENGTH = 64;

/**
 * Connect, re-authorize, rename and remove the OAuth accounts of one
 * connector, with the feedback each outcome needs. Use it from a component
 * keyed by connector id, so a running flow's state never shows on another one.
 */
export const useConnectorAccountFlows = (connector: ConnectorWithTools) => {
  const { t } = useTranslation('tool');

  const connectConnectorAccount = useToolStore((s) => s.connectConnectorAccount);
  const reauthorizeConnectorAccount = useToolStore((s) => s.reauthorizeConnectorAccount);
  const renameConnectorAccount = useToolStore((s) => s.renameConnectorAccount);
  const removeConnectorAccount = useToolStore((s) => s.removeConnectorAccount);

  const flows = useAccountFlows({
    connect: (window) => connectConnectorAccount(connector.id, window),
    count: () => connector.links?.length ?? 0,
    nameOf: (linkId) =>
      linkId
        ? connectorSelectors.connectorLinkName(connector.id, linkId)(useToolStore.getState())
        : undefined,
    reauthorize: (linkId, window) => reauthorizeConnectorAccount(connector.id, linkId, window),
    remove: (linkId) => removeConnectorAccount(connector.id, linkId),
  });

  const rename = (link: ConnectorLinkSummary) => {
    openRenameModal({
      defaultValue: link.name,
      description: t('connector.account.renameDesc'),
      maxLength: MAX_ACCOUNT_NAME_LENGTH,
      title: t('connector.account.renameTitle'),
      onSave: async (name) => {
        try {
          await renameConnectorAccount(connector.id, link.id, name);
        } catch (error) {
          // Same as the other writes: refetch the stale gate and let the
          // controls turn disabled; the dialog closes on its own.
          if (isPermissionRejection(error)) {
            void refreshConnectorManagePolicy();
            return;
          }
          toast.error(
            isConnectorLinkNameConflict(error)
              ? t('connector.account.renameConflict', { name })
              : t('connector.account.renameFailed', {
                  reason: formatAccountErrorReason(t, error),
                }),
          );
          // Rejecting keeps the dialog open with the typed name to fix.
          throw error;
        }
      },
    });
  };

  return { ...flows, rename };
};
