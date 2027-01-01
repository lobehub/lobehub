import { confirmModal, toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { refreshConnectorManagePolicy } from '@/services/connectorManagePolicy';
import type {
  ConnectorAccountFlowResult,
  ConnectorLinkSummary,
} from '@/store/tool/slices/connector';
import { ConnectorOAuthError, openConnectorOAuthPopup } from '@/utils/connectorOAuth';

import {
  formatAccountErrorReason,
  isDismissedAuthorization,
  isPermissionRejection,
} from './accountFlowError';
import { type AccountBusy } from './accountsModel';

type FlowAccount = Pick<ConnectorLinkSummary, 'id' | 'name'>;
interface FlowWindow {
  popup: Window | null | undefined;
}

export interface AccountActions {
  connect: (window: FlowWindow) => Promise<ConnectorAccountFlowResult>;
  /** How many accounts are connected now. */
  count: () => number;
  /** The current name of an account, read once a flow has ended. */
  nameOf: (accountId?: string) => string | undefined;
  reauthorize: (accountId: string, window: FlowWindow) => Promise<ConnectorAccountFlowResult>;
  remove: (accountId: string) => Promise<void>;
}

/**
 * Connect, re-authorize and remove the accounts of one app, with the feedback
 * each outcome needs. What connects them is up to `actions`. Use it from a
 * component keyed by app, so a running flow's state never shows on another one.
 */
export const useAccountFlows = (actions: AccountActions) => {
  const { t } = useTranslation('tool');
  const { nameOf } = actions;

  const [busy, setBusy] = useState<AccountBusy>();
  // A failed authorization stays in place: the toast is usually gone by the
  // time the user is back from the provider's window.
  const [failure, setFailure] = useState<string>();

  const reportFailure = (error: unknown, lead: (reason: string) => string) => {
    if (isDismissedAuthorization(error)) return;
    // A stale manage policy: refetch it so the controls turn disabled with
    // their reason, as the rest of the connector page does.
    if (isPermissionRejection(error)) {
      void refreshConnectorManagePolicy();
      return;
    }
    const message = lead(formatAccountErrorReason(t, error));
    toast.error(message);
    setFailure(message);
  };

  const announceConnect = (result: ConnectorAccountFlowResult) => {
    const name = nameOf(result.linkId);
    if (result.outcome === 'matchedExisting') {
      // Nothing new shows up in the list, so this is the only sign of what happened.
      toast.info({
        description: t('connector.account.alreadyConnectedDesc'),
        title: name
          ? t('connector.account.alreadyConnected', { name })
          : t('connector.account.alreadyConnectedUnnamed'),
      });
      return;
    }
    // The new row is the result; the toast only acknowledges it.
    if (name) toast.success(t('connector.account.connected', { name }));
  };

  const announceReauthorize = (result: ConnectorAccountFlowResult, target: FlowAccount) => {
    if (result.outcome === 'matchedExisting') {
      // The provider signed in as another connected account; that one was
      // refreshed, the account the user picked was not.
      toast.warning({
        description: t('connector.account.reauthorizeMismatchDesc', {
          // The store is refetched before the action resolves, so the matched
          // account is listed; its raw id is the last resort.
          matched: nameOf(result.linkId) ?? result.linkId ?? '',
          name: target.name,
        }),
        title: t('connector.account.reauthorizeMismatch', { name: target.name }),
      });
      return;
    }
    toast.success(
      t('connector.account.reauthorized', { name: nameOf(result.linkId) ?? target.name }),
    );
  };

  /** Call from the click itself: the web popup must open before any await. */
  const connect = async () => {
    const popup = openConnectorOAuthPopup();
    const lead = (reason: string) => t('connector.account.connectFailed', { reason });
    setFailure(undefined);
    if (popup === null) {
      reportFailure(new ConnectorOAuthError('blocked'), lead);
      return;
    }
    setBusy({ kind: 'connect' });
    try {
      announceConnect(await actions.connect({ popup }));
    } catch (error) {
      reportFailure(error, lead);
    } finally {
      setBusy(undefined);
    }
  };

  /** Call from the click itself, like {@link connect}. */
  const reauthorize = async (link: FlowAccount) => {
    const popup = openConnectorOAuthPopup();
    const lead = (reason: string) =>
      t('connector.account.reauthorizeFailed', { name: link.name, reason });
    setFailure(undefined);
    if (popup === null) {
      reportFailure(new ConnectorOAuthError('blocked'), lead);
      return;
    }
    setBusy({ kind: 'reauthorize', linkId: link.id });
    try {
      announceReauthorize(await actions.reauthorize(link.id, { popup }), link);
    } catch (error) {
      reportFailure(error, lead);
    } finally {
      setBusy(undefined);
    }
  };

  const remove = (link: FlowAccount, removeNote?: string) => {
    confirmModal({
      // The modal's built-in label is not localized.
      cancelText: t('cancel', { ns: 'common' }),
      content: [
        removeNote,
        actions.count() <= 1
          ? t('connector.account.removeLastConfirmContent')
          : t('connector.account.removeConfirmContent'),
      ]
        .filter(Boolean)
        .join(' '),
      okButtonProps: { danger: true },
      okText: t('connector.account.removeConfirmOk'),
      onOk: async () => {
        setFailure(undefined);
        setBusy({ kind: 'remove', linkId: link.id });
        try {
          await actions.remove(link.id);
        } catch (error) {
          reportFailure(error, (reason) =>
            t('connector.account.removeFailed', { name: link.name, reason }),
          );
        } finally {
          setBusy(undefined);
        }
      },
      title: t('connector.account.removeConfirmTitle', { name: link.name }),
    });
  };

  return { busy, connect, failure, reauthorize, remove };
};
