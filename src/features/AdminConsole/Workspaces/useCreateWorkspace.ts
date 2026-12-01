import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { adminConsoleService } from '@/services/adminConsole';

import { getWorkspaceErrorText } from './errorText';

interface UseCreateWorkspaceParams {
  /**
   * Closes the dialog that hosts the form. Called only after `onCreated` has
   * resolved, so the row is already behind the dialog when it goes away.
   */
  onClose: () => void;
  /** Refreshes the list the dialog was opened from. Awaited before closing. */
  onCreated: () => Promise<unknown> | void;
}

/**
 * State and submit flow for the "new workspace" dialog.
 *
 * The dialog used to stay open after a successful create: the list refreshed
 * behind it, so the only sign anything happened was a toast in the corner, and
 * admins read that as "create did nothing". Success therefore closes the dialog
 * — but only once the list carries the new row, which is what makes closing it
 * legible. A failure keeps the dialog and the typed name, so a rename is a
 * retry instead of a restart.
 */
export const useCreateWorkspace = ({ onClose, onCreated }: UseCreateWorkspaceParams) => {
  const { t } = useTranslation('adminConsole');
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    const nextName = name.trim();
    // `loading` also drops the second click a slow request would otherwise turn
    // into a second workspace.
    if (!nextName || loading) return;

    setLoading(true);

    try {
      await adminConsoleService.createWorkspace({ name: nextName });
    } catch (error) {
      // The dialog keeps both the typed name and the reason, so the admin can
      // correct it in place.
      toast.error(getWorkspaceErrorText(error, t));
      setLoading(false);
      return;
    }

    toast.success(t('workspaces.created'));

    try {
      await onCreated();
    } catch {
      // The refresh is not the create: reporting it here would say the workspace
      // failed when it exists, and SWR revalidates on focus anyway. What it must
      // not do is keep the dialog open, where the next click creates a second one.
    }

    onClose();
  };

  return { loading, name, setName, submit };
};
