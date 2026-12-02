import { confirmModal as baseConfirmModal, type ModalConfirmConfig } from '@lobehub/ui';
import { t } from 'i18next';

/**
 * `confirmModal` from `@lobehub/ui` falls back to a hard-coded English "Cancel".
 * Default `cancelText` to the localized `common:cancel` so every call site follows the UI language.
 */
export const confirmModal = (config: ModalConfirmConfig) =>
  baseConfirmModal({ ...config, cancelText: config.cancelText ?? t('cancel', { ns: 'common' }) });
