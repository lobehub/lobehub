import { filterEnabledCredentials } from '@lobechat/types';
import { Icon, Text } from '@lobehub/ui';
import { KeyRoundIcon, PlusIcon } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useIsWorkspaceViewer } from '@/business/client/hooks/useIsWorkspaceViewer';
import { createCreateCredModal } from '@/features/Settings/creds/features/CreateCredModal';
import {
  personalCredsApi,
  workspaceCredsApi,
} from '@/features/Settings/creds/features/useCredsApi';
import { usePermission } from '@/hooks/usePermission';
import { refreshScopedCreds, useCredsForContext } from '@/hooks/useScopedCreds';

import { INSERT_ACTION_TAG_COMMAND } from '../../InputEditor/ActionTag/command';
import { useChatInputStore } from '../../store';
import { type ActionDropdownMenuItems } from '../components/ActionDropdown';
import SubmenuChevron from '../components/SubmenuChevron';

/**
 * The composer's vault: the saved credentials a run in this scope can use. Picking one puts a
 * chip in the message that names it by key; the value never enters the message. The chip
 * selects the credentials tool, which is how the run uses it.
 */
export const useVaultMenuItem = (
  close: () => void,
  disabledKeys?: string[],
): ActionDropdownMenuItems[number] => {
  const { t } = useTranslation('chat');
  const editor = useChatInputStore((s) => s.editor);
  const workspaceId = useActiveWorkspaceId();
  const isViewer = useIsWorkspaceViewer();
  const { allowed: canManagePersonal } = usePermission('manage_provider_key');
  // The hook runs only while the menu is open, so the list is fetched on demand.
  const { data, error, isLoading } = useCredsForContext();

  return useMemo(() => {
    const canCreate = workspaceId ? !isViewer : canManagePersonal;

    const credentialItems: ActionDropdownMenuItems = filterEnabledCredentials(
      data ?? [],
      disabledKeys,
    ).map((cred) => ({
      extra:
        cred.ownerType === 'organization' || cred.ownerDisplayName ? (
          <Text ellipsis fontSize={12} type={'secondary'}>
            {cred.ownerType === 'organization'
              ? t('plus.vault.workspace')
              : t('plus.vault.sharedBy', { name: cred.ownerDisplayName })}
          </Text>
        ) : undefined,
      icon: <Icon icon={KeyRoundIcon} />,
      key: `credential-${cred.key}`,
      label: cred.name || cred.key,
      onClick: () => {
        close();
        editor?.focus();
        editor?.dispatchCommand(INSERT_ACTION_TAG_COMMAND, {
          category: 'credential',
          label: cred.name || cred.key,
          skipIfExists: true,
          type: cred.key,
        });
      },
    }));

    const statusItems: ActionDropdownMenuItems = isLoading
      ? [{ disabled: true, key: 'vault-loading', label: t('plus.vault.loading') }]
      : error && !data
        ? [
            {
              key: 'vault-load-failed',
              label: t('plus.vault.loadFailed'),
              onClick: () => void refreshScopedCreds(),
            },
          ]
        : credentialItems.length === 0
          ? [
              {
                disabled: true,
                key: 'vault-empty',
                label: data?.length
                  ? t('creds.agent.noneEnabled', { ns: 'setting' })
                  : t('plus.vault.empty'),
              },
            ]
          : [];

    const createItem: ActionDropdownMenuItems[number] = {
      disabled: !canCreate,
      icon: PlusIcon,
      key: 'vault-new',
      label: t('plus.vault.new'),
      onClick: () => {
        close();
        createCreateCredModal({
          credsApi: workspaceId ? workspaceCredsApi : personalCredsApi,
          onSuccess: () => void refreshScopedCreds(),
          type: 'kv-env',
        });
      },
    };

    return {
      children: [...credentialItems, ...statusItems, { type: 'divider' as const }, createItem],
      extra: <SubmenuChevron />,
      icon: KeyRoundIcon,
      key: 'vault',
      label: t('plus.vault.title'),
    } as ActionDropdownMenuItems[number];
  }, [
    canManagePersonal,
    close,
    data,
    disabledKeys,
    editor,
    error,
    isLoading,
    isViewer,
    t,
    workspaceId,
  ]);
};
