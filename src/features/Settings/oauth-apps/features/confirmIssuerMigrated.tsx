import { confirmModal } from '@lobehub/ui';
import { t } from 'i18next';

/**
 * The old address refuses the app at once, for whatever still uses it. For a
 * tool that people install that is every copy they have not updated.
 */
export const confirmIssuerMigrated = ({
  isWeb,
  oldIssuer,
  onOk,
}: {
  isWeb: boolean;
  oldIssuer: string;
  onOk: () => Promise<unknown>;
}) =>
  confirmModal({
    cancelText: t('cancel', { ns: 'common' }),
    content: t(
      isWeb
        ? 'oauthApp.migration.confirm.content.web'
        : 'oauthApp.migration.confirm.content.device',
      { ns: 'auth', oldIssuer },
    ),
    okButtonProps: { danger: true },
    okText: t('oauthApp.migration.confirm.ok', { ns: 'auth' }),
    onOk: async () => {
      await onOk();
    },
    title: t('oauthApp.migration.confirm.title', { ns: 'auth' }),
  });
