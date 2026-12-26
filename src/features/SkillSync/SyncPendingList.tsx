'use client';

import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import { Block, Button, Empty, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowDownIcon, ArrowUpIcon, CircleCheckIcon, TriangleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useToolStore } from '@/store/tool';
import { agentSkillsSelectors } from '@/store/tool/selectors';

import {
  SKILL_SYNC_GROUPS,
  type SkillSyncGroup,
  type SkillSyncItem,
  type SkillSyncOverview,
} from './skillSyncOverview';
import { matchesKeyword, skillEntryPath, skillRootLabel, uploadableDirs } from './skillSyncView';
import { useNoteText } from './useNoteText';
import { useSkillSyncRun } from './useSkillSync';

const styles = stylex.create({
  icon: {
    color: cssVar.colorTextSecondary,
    flex: 'none',
  },
  link: {
    color: 'inherit',
    display: 'block',
    flex: '1',
    minWidth: 0,
    paddingBlock: 10,
    paddingInlineStart: 16,
  },
  row: {
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillQuaternary },
    borderBlockStartColor: cssVar.colorFillSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: { 'default': 1, ':first-child': 0 },
    paddingInlineEnd: 12,
  },
  warning: {
    color: cssVar.colorWarning,
  },
});

/** The one thing a row can do right here; anything that needs reading happens on its page. */
const RowAction = ({ group, item }: { group: SkillSyncGroup; item: SkillSyncItem }) => {
  const { t } = useTranslation('setting');
  const run = useSkillSyncRun();
  const { entry, view } = item;
  const { dir, id } = entry;

  if (group === 'decide') {
    const to = skillEntryPath(entry);
    return (
      to && (
        <WorkspaceLink to={to}>
          <Button size={'small'} tabIndex={-1}>
            {t('skillSync.action.decide')}
          </Button>
        </WorkspaceLink>
      )
    );
  }
  if (view.action === 'openFolder' && dir)
    return (
      <Button size={'small'} onClick={() => run.openFolder(dir)}>
        {t('skillSync.action.openFolder')}
      </Button>
    );
  if (view.action === 'upload' && dir)
    return (
      <Button loading={run.running} size={'small'} onClick={() => run.upload({ dirs: [dir] })}>
        {t(id ? 'skillSync.action.syncChanges' : 'skillSync.action.upload')}
      </Button>
    );
  if (view.action === 'download' && id)
    return (
      <Button loading={run.running} size={'small'} onClick={() => run.download({ ids: [id] })}>
        {t(group === 'changes' ? 'skillSync.action.syncChanges' : 'skillSync.action.download')}
      </Button>
    );
  return null;
};

const directionOf = ({ state }: SkillSyncEntry) =>
  state === 'local-changes' ? ArrowUpIcon : state === 'cloud-changes' ? ArrowDownIcon : undefined;

const PendingRow = ({ group, item }: { group: SkillSyncGroup; item: SkillSyncItem }) => {
  const { entry, view } = item;
  const note = useNoteText(view.note);
  // The folders know their own description; a skill only the cloud has gets it from the library.
  const libraryDescription = useToolStore(
    (s) => agentSkillsSelectors.getAgentSkills(s).find(({ id }) => id === entry.id)?.description,
  );
  const to = skillEntryPath(entry);
  const dir = entry.dir ?? entry.duplicates?.[0];
  const icon = group === 'decide' ? TriangleAlertIcon : (directionOf(entry) ?? SkillsIcon);

  const content = (
    <Flexbox horizontal align={'center'} gap={12}>
      <Icon
        icon={icon}
        size={ICON_SIZE.md}
        {...stylex.props(styles.icon, group === 'decide' && styles.warning)}
      />
      <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
        <Flexbox horizontal align={'center'} gap={8}>
          <Text ellipsis weight={500}>
            {entry.name}
          </Text>
          {group === 'local' && dir && <Tag size={'small'}>{skillRootLabel(dir)}</Tag>}
        </Flexbox>
        <Text ellipsis fontSize={12} type={'secondary'}>
          {note ?? entry.description ?? libraryDescription}
        </Text>
      </Flexbox>
    </Flexbox>
  );

  return (
    <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.row)}>
      {to ? (
        <WorkspaceLink to={to} {...stylex.props(styles.link)}>
          {content}
        </WorkspaceLink>
      ) : (
        <div {...stylex.props(styles.link)}>{content}</div>
      )}
      <RowAction group={group} item={item} />
    </Flexbox>
  );
};

/** What one click settles for a whole group. */
const GroupAction = ({ group, items }: { group: SkillSyncGroup; items: SkillSyncItem[] }) => {
  const { t } = useTranslation('setting');
  const run = useSkillSyncRun();
  const entries = items.map(({ entry }) => entry);
  const button = (label: string, onClick: () => void): ReactNode => (
    <Button loading={run.running} size={'small'} type={'primary'} onClick={onClick}>
      {label}
    </Button>
  );

  if (group === 'local') {
    const dirs = uploadableDirs(entries);
    if (dirs.length > 1)
      return button(t('skillSync.action.uploadAll', { count: dirs.length }), () =>
        run.upload({ dirs }),
      );
  }
  if (group === 'cloud') {
    const ids = entries.flatMap(({ id }) => id ?? []);
    if (ids.length > 1)
      return button(t('skillSync.action.downloadAll', { count: ids.length }), () =>
        run.download({ ids }),
      );
  }
  return null;
};

interface SyncPendingListProps {
  keyword: string;
  overview: SkillSyncOverview;
}

const SyncPendingList = ({ keyword, overview }: SyncPendingListProps) => {
  const { t } = useTranslation('setting');
  const visible = SKILL_SYNC_GROUPS.map((group) => ({
    group,
    items: overview.groups[group].filter(({ entry }) => matchesKeyword(entry.name, keyword)),
  })).filter(({ items }) => items.length > 0);

  if (visible.length === 0)
    return (
      <Empty
        description={t(keyword ? 'skillSync.pending.noMatch' : 'skillSync.pending.empty')}
        icon={keyword ? SkillsIcon : CircleCheckIcon}
        style={{ paddingBlock: 48 }}
      />
    );

  return visible.map(({ group, items }) => (
    <Flexbox as={'section'} gap={8} key={group}>
      <Flexbox horizontal align={'center'} gap={12} style={{ minHeight: 28 }}>
        <Flexbox horizontal align={'baseline'} flex={1} gap={8} style={{ minWidth: 0 }}>
          <Text style={{ flex: 'none' }} weight={500}>
            {t(`skillSync.group.${group}`)} {items.length}
          </Text>
          <Text ellipsis fontSize={12} type={'secondary'}>
            {t(`skillSync.group.${group}Desc`)}
          </Text>
        </Flexbox>
        <GroupAction group={group} items={items} />
      </Flexbox>
      <Block style={{ overflow: 'hidden' }} variant={'outlined'}>
        {items.map((item) => (
          <PendingRow
            group={group}
            item={item}
            key={item.entry.dir ?? item.entry.duplicates?.[0] ?? item.entry.id}
          />
        ))}
      </Block>
    </Flexbox>
  ));
};

SyncPendingList.displayName = 'SkillSyncPendingList';

export default SyncPendingList;
