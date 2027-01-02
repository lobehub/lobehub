import { confirmModal, toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { passkey, useListPasskeys } from '@/libs/better-auth/auth-client';
import {
  getDefaultPasskeyName,
  isPasskeyPromptEnded,
  PASSKEY_ALREADY_REGISTERED_CODE,
  SESSION_NOT_FRESH_CODE,
} from '@/libs/better-auth/utils/passkey';
import { useUserStore } from '@/store/user';
import { saveToast } from '@/store/utils/saveToast';

import { openLegacyPasskeysNotice } from './openLegacyPasskeysNotice';
import { usePasskeyRecovery } from './usePasskeyRecovery';

export interface PasskeyItem {
  createdAt?: Date | string | null;
  credentialID: string;
  id: string;
  lastUsedAt?: Date | string | null;
  /** Bound to the domain the deployment used before; only set when it has one. */
  legacy?: boolean;
  name?: string | null;
}

/**
 * Passkeys of the signed-in user. The Better Auth client reloads the list itself after a passkey
 * is added, renamed or deleted. It resolves with `{ data, error }` instead of throwing.
 */
export const usePasskeys = () => {
  const { t } = useTranslation(['auth', 'common']);
  const openLogin = useUserStore((s) => s.openLogin);
  const { data, error, isPending, refetch } = useListPasskeys();
  const [adding, setAdding] = useState(false);
  const passkeys = (data ?? []) as PasskeyItem[];
  const recovery = usePasskeyRecovery();

  const askToSignInAgain = () =>
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: t('profile.passkey.verify.description'),
      okText: t('profile.passkey.verify.ok'),
      onOk: () => openLogin(),
      title: t('profile.passkey.verify.title'),
    });

  /** Rejects when the passkey was not deleted, after reporting why. */
  const deletePasskey = async (id: string) => {
    try {
      const credentialId = passkeys.find((item) => item.id === id)?.credentialID;
      // First, so that a passkey that is gone here cannot open the master key any more.
      if (credentialId) await recovery.remove(credentialId);
      const { error } = await passkey.deletePasskey({ id });
      if (error) throw error;
      toast.success(t('profile.passkey.delete.success'));
    } catch (error) {
      console.error('Failed to delete passkey:', error);
      saveToast(error, { hideCause: true, title: t('profile.passkey.delete.failed') });
      throw error;
    }
  };

  /** Nothing tells which old passkey is on this device, so with several the list is the picker. */
  const suggestDeletingLegacy = () => {
    const legacy = passkeys.filter((item) => item.legacy);
    if (legacy.length === 0) return;
    if (legacy.length > 1) {
      openLegacyPasskeysNotice();
      return;
    }

    confirmModal({
      cancelText: t('profile.passkey.legacy.suggest.keep'),
      content: t('profile.passkey.legacy.suggest.description'),
      okButtonProps: { danger: true },
      okText: t('profile.passkey.legacy.suggest.ok'),
      onOk: () => deletePasskey(legacy[0].id),
      title: t('profile.passkey.legacy.suggest.title'),
    });
  };

  const addPasskey = async () => {
    if (adding) return;
    setAdding(true);

    try {
      const result = await passkey.addPasskey({ name: getDefaultPasskeyName() });
      const code = (result.error as { code?: string } | null)?.code;

      if (!result.error) {
        toast.success(t('profile.passkey.add.success'));
        suggestDeletingLegacy();
      } else if (code === SESSION_NOT_FRESH_CODE) askToSignInAgain();
      else if (code === PASSKEY_ALREADY_REGISTERED_CODE)
        toast.info(t('profile.passkey.add.alreadyRegistered'));
      else if (isPasskeyPromptEnded(code)) toast.info(t('profile.passkey.add.incomplete'));
      else throw result.error;
    } catch (error) {
      console.error('Failed to add passkey:', error);
      saveToast(error, {
        hideCause: true,
        retry: addPasskey,
        title: t('profile.passkey.add.failed'),
      });
    } finally {
      setAdding(false);
    }
  };

  /** Rejects when the name was not saved, after reporting why. */
  const renamePasskey = async (id: string, name: string) => {
    try {
      const { error } = await passkey.updatePasskey({ id, name });
      if (error) throw error;
    } catch (error) {
      console.error('Failed to rename passkey:', error);
      saveToast(error, { hideCause: true, title: t('profile.passkey.rename.failed') });
      throw error;
    }
  };

  return {
    addPasskey,
    adding,
    deletePasskey,
    error,
    isLoading: isPending,
    isRecovery: recovery.has,
    passkeys,
    refetch,
    renamePasskey,
  };
};
