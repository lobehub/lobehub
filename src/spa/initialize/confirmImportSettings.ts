import { confirmModal } from '@lobehub/ui';
import { t } from 'i18next';

import { getShareSettingsProviders, type ShareSettings } from '@/services/share';

/**
 * Ask before a `?settings=` link changes the user's provider settings. Resolves
 * `true` only when the user confirms.
 */
export const confirmImportSettings = (settings: ShareSettings): Promise<boolean> =>
  new Promise((resolve) => {
    const providers = getShareSettingsProviders(settings).join(', ');

    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: t('importUrlSettings.confirm.content', { ns: 'common', providers }),
      okText: t('importUrlSettings.confirm.ok', { ns: 'common' }),
      onCancel: () => resolve(false),
      onOk: () => resolve(true),
      title: t('importUrlSettings.confirm.title', { ns: 'common' }),
    });
  });
