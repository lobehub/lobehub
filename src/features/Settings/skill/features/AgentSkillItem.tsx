'use client';

import { type SkillListItem } from '@lobechat/types';
import { Button, confirmModal, DropdownMenu, Flexbox, Icon, stopPropagation } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { DownloadIcon, LaptopIcon, MoreHorizontalIcon, Trash2 } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import MarketSkillIcon from '@/components/MarketSkillIcon';
import { ICON_DISPLAY_SIZE, ICON_SIZE } from '@/const/iconSize';
import {
  GitHubSkillUpdate,
  GitHubSkillUpdateIndicator,
  hasGitHubSource,
} from '@/features/AgentSkillDetail/GitHubSkillUpdate';
import { openAgentSkillDetailModal } from '@/features/AgentSkillDetail/openAgentSkillDetailModal';
import NavItem from '@/features/NavPanel/components/NavItem';
import { usePermission } from '@/hooks/usePermission';
import { useResourceManageable } from '@/hooks/useResourceManageable';
import { agentSkillService } from '@/services/skill';
import { useElectronStore } from '@/store/electron';
import { skillSyncSelectors } from '@/store/electron/selectors';
import { useToolStore } from '@/store/tool';
import { downloadFile } from '@/utils/client/downloadFile';

import { RowMoreMenu } from './RowActions';
import SkillListRow, { useSkillListVariant } from './SkillListRow';
import { librarySkillView } from './SkillSync/skillSyncView';
import { useSkillSyncRow } from './SkillSync/useSkillSyncRow';
import { styles } from './style';

interface AgentSkillItemProps {
  isSelected?: boolean;
  onSelect?: () => void;
  skill: SkillListItem;
  /** Show where the skill stands on this computer (desktop, personal library). */
  syncable?: boolean;
}

const AgentSkillItem = memo<AgentSkillItemProps>(({ skill, isSelected, onSelect, syncable }) => {
  const { t } = useTranslation('setting');
  const { t: tc } = useTranslation('common');
  const { t: tp } = useTranslation('plugin');
  const [loading, setLoading] = useState(false);
  const { allowed: canEdit } = usePermission('edit_own_content');

  const isPage = useSkillListVariant() === 'page';
  const canManage = useResourceManageable(skill.userId);

  const deleteAgentSkill = useToolStore((s) => s.deleteAgentSkill);
  const title = skill.name;

  const syncEntry = useElectronStore(
    (s) => (syncable ? skillSyncSelectors.linkedEntry(skill.id)(s) : undefined),
    isEqual,
  );
  const syncProblem = useElectronStore(skillSyncSelectors.problemOf(syncEntry?.name), isEqual);
  const autoSync = useElectronStore((s) => !!skillSyncSelectors.snapshot(s)?.autoSync);
  const syncView = librarySkillView(syncEntry, { autoSync, problem: syncProblem });
  const sync = useSkillSyncRow(syncEntry, syncView);

  const renderIcon = (size: number, marketSize = size) => {
    const fallback = <Icon icon={SkillsIcon} size={size} />;
    if (skill.source !== 'market') return fallback;

    return (
      <MarketSkillIcon
        fallback={fallback}
        identifier={skill.identifier}
        name={skill.name}
        size={marketSize}
      />
    );
  };

  // ===== Handlers =====

  const handleDownload = async () => {
    if (!skill.zipFileHash) return;
    setLoading(true);
    try {
      const result = await agentSkillService.getZipUrl(skill.id);
      if (result.url) {
        await downloadFile(result.url, `${result.name || skill.name}.zip`);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleUninstall = () => {
    if (!canEdit || !canManage) return;
    confirmModal({
      okButtonProps: { danger: true },
      onOk: async () => {
        setLoading(true);
        try {
          await deleteAgentSkill(skill.id);
        } finally {
          setLoading(false);
        }
      },
      content: tp('store.actions.confirmUninstall'),
      okText: tp('store.actions.uninstall'),
      title: tp('store.actions.uninstall'),
    });
  };

  // ===== Status & Actions =====

  const tracked = hasGitHubSource(skill);
  const updateAction = tracked ? <GitHubSkillUpdate compact skill={skill} /> : null;

  const renderActions = () => {
    return (
      <DropdownMenu
        placement="bottomRight"
        items={[
          ...(skill.zipFileHash
            ? [
                {
                  icon: <DownloadIcon size="1em" />,
                  key: 'download',
                  label: tc('download'),
                  onClick: handleDownload,
                },
                { type: 'divider' as const },
              ]
            : []),
          {
            danger: true,
            disabled: !canEdit,
            icon: <Trash2 size="1em" />,
            key: 'uninstall',
            label: tp('store.actions.uninstall'),
            onClick: handleUninstall,
          },
        ]}
      >
        <Button
          aria-label={t('connectorMarket.action.manage')}
          disabled={!canEdit}
          icon={<Icon icon={MoreHorizontalIcon} />}
          loading={loading}
        />
      </DropdownMenu>
    );
  };

  // ===== Detail Modal =====

  const handleOpenDetail = () => openAgentSkillDetailModal(skill.id);

  if (isPage) {
    return (
      <SkillListRow
        active={isSelected}
        icon={() => renderIcon(ICON_SIZE.xl, ICON_DISPLAY_SIZE.md)}
        summary={sync.summary ?? skill.description}
        title={title}
        extra={
          <>
            {sync.button ?? updateAction}
            <RowMoreMenu
              items={[
                ...(syncView.downloadable
                  ? [
                      {
                        disabled: sync.running,
                        icon: <Icon icon={LaptopIcon} />,
                        key: 'downloadHere',
                        label: t('skillSync.action.download'),
                        onClick: () => void sync.download(),
                      },
                    ]
                  : []),
                ...(skill.zipFileHash
                  ? [
                      {
                        disabled: loading,
                        icon: <Icon icon={DownloadIcon} />,
                        key: 'download',
                        label: tc('download'),
                        onClick: handleDownload,
                      },
                    ]
                  : []),
                {
                  danger: true,
                  disabled: !canEdit || !canManage || loading,
                  icon: <Icon icon={Trash2} />,
                  key: 'uninstall',
                  label: tp('store.actions.uninstall'),
                  onClick: handleUninstall,
                },
              ]}
              onOpenDetail={onSelect ?? handleOpenDetail}
            />
          </>
        }
        onClick={onSelect ?? handleOpenDetail}
      />
    );
  }

  if (onSelect) {
    return (
      <NavItem
        active={isSelected}
        icon={() => renderIcon(ICON_SIZE.lg)}
        role="button"
        slots={{ titleSuffix: tracked && <GitHubSkillUpdateIndicator id={skill.id} /> }}
        tabIndex={0}
        title={title}
        onClick={onSelect}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelect();
          }
        }}
      />
    );
  }

  return (
    <Flexbox
      horizontal
      align="center"
      className={stylex.props(styles.container).className}
      gap={16}
      justify="space-between"
      style={{
        ...(isSelected ? { background: 'var(--lobe-color-primary-bg)', borderRadius: 6 } : {}),
        ...(onSelect ? { cursor: 'pointer' } : {}),
      }}
      onClick={onSelect}
    >
      <Flexbox horizontal align="center" gap={8} style={{ flex: 1, overflow: 'hidden' }}>
        <Flexbox
          horizontal
          align="center"
          gap={8}
          style={{ cursor: onSelect ? undefined : 'pointer' }}
          onClick={onSelect ? undefined : handleOpenDetail}
        >
          <div {...stylex.props(styles.icon)}>{renderIcon(ICON_SIZE.sm)}</div>
          <span {...stylex.props(styles.title)}>{title}</span>
        </Flexbox>
      </Flexbox>
      {!onSelect && (
        <Flexbox horizontal align="center" gap={8} onClick={stopPropagation}>
          {updateAction}
          {renderActions()}
        </Flexbox>
      )}
    </Flexbox>
  );
});

AgentSkillItem.displayName = 'AgentSkillItem';

export default AgentSkillItem;
