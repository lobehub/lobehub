'use client';

import { Button, Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { MessageSquareIcon, Trash2Icon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import MCPInstallProgress from '@/features/MCP/MCPInstallProgress';

import { useMcpActionButton } from './useMcpActionButton';

const ActionButton = memo(() => {
  const { t } = useTranslation(['discover', 'plugin']);
  const {
    canCreate,
    canEdit,
    canInstall,
    createBlockedReason,
    editBlockedReason,
    identifier,
    installBlockedReason,
    installPlugin,
    installed,
    isAuthLoading,
    isInstalling,
    isLaunching,
    isUninstalling,
    tryInChat,
    uninstallPlugin,
  } = useMcpActionButton();

  const uninstallLabel = t('plugin:store.actions.uninstall');

  return installed ? (
    <Flexbox horizontal gap={8}>
      <Tooltip title={!canCreate ? createBlockedReason : undefined}>
        <Button
          block
          disabled={!canCreate || isUninstalling}
          icon={<Icon icon={MessageSquareIcon} size={18} />}
          loading={isLaunching}
          size={'large'}
          type={'primary'}
          onClick={tryInChat}
        >
          {t('mcp.details.sidebar.tryInChat')}
        </Button>
      </Tooltip>

      <Tooltip title={!canEdit ? (editBlockedReason ?? uninstallLabel) : uninstallLabel}>
        <Button
          aria-label={uninstallLabel}
          disabled={!canEdit || isLaunching}
          icon={<Icon icon={Trash2Icon} size={20} />}
          loading={isUninstalling}
          size={'large'}
          style={{ minWidth: 45 }}
          styles={{
            icon: { height: 20 },
          }}
          onClick={uninstallPlugin}
        />
      </Tooltip>
    </Flexbox>
  ) : (
    <>
      <Tooltip title={installBlockedReason}>
        <Button
          block
          disabled={!canInstall}
          loading={isInstalling || isAuthLoading}
          size={'large'}
          type={'primary'}
          onClick={installPlugin}
        >
          {t('mcp.details.sidebar.install')}
        </Button>
      </Tooltip>
      <MCPInstallProgress identifier={identifier!} />
    </>
  );
});

export default ActionButton;
