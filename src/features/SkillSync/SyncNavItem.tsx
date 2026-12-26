'use client';

import { cssVar, Text } from '@lobehub/ui';
import { CloudIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import NavItem from '@/features/NavPanel/components/NavItem';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useActiveLocation } from '@/hooks/useActiveLocation';

import { skillSyncOverview, skillSyncStatus } from './skillSyncOverview';
import { SKILL_SYNC_PATH } from './skillSyncView';
import { useSkillSync } from './useSkillSync';

/** The sidebar's one line about sync: how this computer stands, and the way to its page. */
const SyncNavItem = () => {
  const { t } = useTranslation('setting');
  const { pathname } = useActiveLocation();
  const { available, error, snapshot } = useSkillSync();
  if (!available) return null;

  const overview = skillSyncOverview(snapshot);
  const status = skillSyncStatus(snapshot, overview, !!error || !!snapshot?.lastError);
  const { changes, decide, local } = overview.groups;
  const warning = status === 'decide' || status === 'failed';

  const label = () => {
    switch (status) {
      case 'failed': {
        return t('skillSync.nav.failed');
      }
      case 'decide': {
        return t('skillSync.nav.decide', { count: decide.length });
      }
      case 'changes': {
        return t('skillSync.nav.changes', { count: changes.length });
      }
      case 'syncing': {
        return t('skillSync.status.syncing');
      }
      case 'idle':
      case 'synced': {
        // With the switch on, what stays only here was left here on purpose.
        if (!snapshot?.autoSync && local.length > 0)
          return t('skillSync.nav.local', { count: local.length });
        return status === 'synced' ? t('skillSync.nav.synced') : undefined;
      }
    }
  };

  return (
    <WorkspaceLink to={SKILL_SYNC_PATH}>
      <NavItem
        icon={CloudIcon}
        title={t('skillSync.page.title')}
        active={
          pathname.endsWith(SKILL_SYNC_PATH) ||
          // A folder only this computer has is listed on that page alone.
          pathname.includes('/skills/local/')
        }
        slots={{
          titleSuffix: (
            <Text
              color={warning ? cssVar.colorWarningText : cssVar.colorTextDescription}
              fontSize={12}
              style={{ flex: 'none' }}
            >
              {label()}
            </Text>
          ),
        }}
      />
    </WorkspaceLink>
  );
};

SyncNavItem.displayName = 'SkillSyncNavItem';

export default SyncNavItem;
