import { confirmModal } from '@lobehub/ui';
import type { TFunction } from 'i18next';

export interface SkillDeleteConfig {
  displayName: string;
  /** How many connected accounts go with it, read when the user asks. */
  getAccountTotal?: () => number;
  onDelete: () => Promise<void> | void;
}

/** Ask before a skill row is deleted; `t` is of the `setting` namespace. */
export const confirmDeleteSkill = (
  { displayName, getAccountTotal, onDelete }: SkillDeleteConfig,
  t: TFunction<'setting'>,
) => {
  // The row stands for the app, so say when several accounts go
  const total = getAccountTotal?.() ?? 1;
  confirmModal({
    content: [
      total > 1 && t('tools.lobehubSkill.disconnectConfirm.allAccounts', { total }),
      t('tools.builtins.uninstallConfirm.desc', { name: displayName }),
    ]
      .filter(Boolean)
      .join(' '),
    okButtonProps: { danger: true },
    onOk: async () => {
      await onDelete();
    },
    title: t('tools.builtins.uninstallConfirm.title', { name: displayName }),
  });
};
