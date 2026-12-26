'use client';

import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import type { SkillListItem } from '@lobechat/types';
import { Button, cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import isEqual from 'fast-deep-equal';
import { TriangleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import MarketSkillIcon from '@/components/MarketSkillIcon';
import { ICON_SIZE } from '@/const/iconSize';
import NavItem from '@/features/NavPanel/components/NavItem';
import { useNavItemMetrics } from '@/features/NavPanel/density';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useElectronStore } from '@/store/electron';
import { skillSyncSelectors } from '@/store/electron/selectors';

import {
  librarySkillView,
  localSkillView,
  skillEntryPath,
  type SkillSyncView,
  uploadableDirs,
} from './skillSyncView';
import { useSkillSyncRun } from './useSkillSync';

interface SectionHeaderProps {
  action?: ReactNode;
  count: number;
  label: string;
}

const SectionHeader = ({ action, count, label }: SectionHeaderProps) => {
  const metrics = useNavItemMetrics();
  return (
    <Flexbox horizontal align={'center'} gap={6} paddingInline={8} style={{ minHeight: 28 }}>
      <Text ellipsis color={metrics.sectionLabelColor} fontSize={12} weight={500}>
        {label}
      </Text>
      <Text color={metrics.sectionLabelColor} fontSize={12} style={{ flex: 1 }}>
        {count}
      </Text>
      {action}
    </Flexbox>
  );
};

interface SkillRowProps {
  icon?: ReactNode;
  name: string;
  to: string;
  view: SkillSyncView;
}

const SkillRow = ({ icon, name, to, view }: SkillRowProps) => {
  const { t } = useTranslation('setting');
  // Encoded on both sides, and `/:workspaceSlug` may come first.
  const active = useActiveLocation().pathname.endsWith(to);

  return (
    <WorkspaceLink to={to}>
      <NavItem
        active={active}
        icon={icon ? () => icon : SkillsIcon}
        title={name}
        slots={
          view.warning
            ? {
                titleSuffix: (
                  <Icon
                    aria-label={t('skillSync.needsDecision')}
                    color={cssVar.colorWarning}
                    icon={TriangleAlertIcon}
                    size={ICON_SIZE.sm}
                    style={{ flex: 'none' }}
                    title={t('skillSync.needsDecision')}
                  />
                ),
              }
            : undefined
        }
      />
    </WorkspaceLink>
  );
};

const LibraryRow = ({ skill, synced }: { skill: SkillListItem; synced: boolean }) => {
  const entry = useElectronStore(skillSyncSelectors.linkedEntry(skill.id), isEqual);
  const problem = useElectronStore(skillSyncSelectors.problemOf(entry?.name), isEqual);
  const autoSync = useElectronStore((s) => !!skillSyncSelectors.snapshot(s)?.autoSync);

  return (
    <SkillRow
      name={skill.name}
      to={`/skills/library/${skill.id}`}
      view={synced ? librarySkillView(entry, { autoSync, problem }) : {}}
      icon={
        skill.source === 'market' ? (
          <MarketSkillIcon
            fallback={<Icon icon={SkillsIcon} size={ICON_SIZE.lg} />}
            identifier={skill.identifier}
            name={skill.name}
            size={ICON_SIZE.lg}
          />
        ) : undefined
      }
    />
  );
};

interface SidebarSectionsProps {
  library: SkillListItem[];
  local: SkillSyncEntry[];
  /** Whether this computer's folders belong to the library on screen. */
  synced: boolean;
}

/** The library's skills, then the ones only this computer has. */
const SidebarSections = ({ library, local, synced }: SidebarSectionsProps) => {
  const { t } = useTranslation('setting');
  const isWorkspace = !!useActiveWorkspaceId();
  const run = useSkillSyncRun();
  const dirs = uploadableDirs(local);

  return (
    <>
      {library.length > 0 && (
        <Flexbox gap={1}>
          <SectionHeader
            count={library.length}
            label={t(isWorkspace ? 'skillSync.section.workspace' : 'skillSync.section.library')}
          />
          {library.map((skill) => (
            <LibraryRow key={skill.id} skill={skill} synced={synced} />
          ))}
        </Flexbox>
      )}
      {local.length > 0 && (
        <Flexbox gap={1}>
          <SectionHeader
            count={local.length}
            label={t('skillSync.section.local')}
            action={
              // One skill has the same button on its own page.
              dirs.length > 1 && (
                <Button
                  loading={run.running}
                  size={'small'}
                  title={t('skillSync.action.uploadAllHint', { count: dirs.length })}
                  type={'text'}
                  onClick={() => run.upload({ dirs })}
                >
                  {t('skillSync.action.uploadAll')}
                </Button>
              )
            }
          />
          {local.map((entry) => {
            const to = skillEntryPath(entry);
            return (
              to && <SkillRow key={to} name={entry.name} to={to} view={localSkillView(entry)} />
            );
          })}
        </Flexbox>
      )}
    </>
  );
};

SidebarSections.displayName = 'SkillSidebarSections';

export default SidebarSections;
