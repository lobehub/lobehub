import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { adminConsoleService } from '@/services/adminConsole';

import { getWorkspaceErrorText } from './errorText';

export type AddMemberRole = 'admin' | 'member';

interface UseAddWorkspaceMembersParams {
  /** Refreshes the member list the dialog was opened from. Awaited before closing. */
  onAdded: () => Promise<unknown> | void;
  /** Closes the dialog that hosts the picker. */
  onClose: () => void;
  workspaceId: string;
}

/**
 * Submit flow for the "add members" dialog.
 *
 * One selection is one batch, so the dialog closes when that batch is done —
 * never between people. It closes after the member list has refreshed, so the
 * new rows are what the admin sees when the dialog leaves, and a refused add
 * (already a member, unknown account) keeps the dialog open with the selection
 * intact so a retry is a click.
 */
export const useAddWorkspaceMembers = ({
  onAdded,
  onClose,
  workspaceId,
}: UseAddWorkspaceMembersParams) => {
  const { t } = useTranslation('adminConsole');
  const [submitting, setSubmitting] = useState(false);

  const submit = async ({ role, userIds }: { role: AddMemberRole; userIds: string[] }) => {
    if (userIds.length === 0 || submitting) return;

    setSubmitting(true);

    try {
      await adminConsoleService.addWorkspaceMembers({ role, userIds, workspaceId });
    } catch (error) {
      // Everything the procedure can refuse (already a member, unknown account,
      // duplicate race) maps to a sentence; an unmapped failure never prints a
      // raw code.
      toast.error(getWorkspaceErrorText(error, t));
      setSubmitting(false);
      return;
    }

    toast.success(t('workspaces.addModal.added', { count: userIds.length }));

    try {
      await onAdded();
    } catch {
      // The members exist server-side. A failed refresh must not keep the dialog
      // open, where the next confirm is refused as "already a member", and it is
      // not the add that failed; SWR revalidates on focus anyway.
    }

    onClose();
  };

  return { submit, submitting };
};
