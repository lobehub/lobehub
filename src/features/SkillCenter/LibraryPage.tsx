'use client';

import { Button, Center, Empty, Flexbox, Popover, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { RefreshCwIcon, SquareCheckIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import AsyncError from '@/components/AsyncError';
import ListSkeleton from '@/components/ListSkeleton';
import DelayedFallback from '@/components/Skeleton/Delayed';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { usePermission } from '@/hooks/usePermission';

import { useSkillSyncRun } from '../SkillSync/useSkillSync';
import AccessMenu from './AccessMenu';
import AccessSwitches from './AccessSwitches';
import AgentIcons from './AgentIcons';
import CardAction from './CardAction';
import Chips from './Chips';
import PageFrame from './PageFrame';
import { FILTER_PARAM, SKILL_INSTALL_PATH, SKILL_SYNC_PATH } from './paths';
import { SidePanel } from './SidePanel';
import {
  countFilters,
  findSkillCard,
  isEverywhere,
  matchesFilter,
  matchesSkill,
  sharedAccess,
  SKILL_FILTERS,
  type SkillCardData,
  type SkillFilter,
  syncTargets,
} from './skillCards';
import SkillPanel from './SkillPanel';
import { SkillGrid, SkillTile } from './SkillTile';
import StatusLabel, { WarningDot } from './StatusLabel';
import Toolbar, { useSkillLayout } from './Toolbar';
import { type Assistant, useAssistants } from './useAssistants';
import { useDeleteSkills } from './useDeleteSkills';
import { usePanel } from './usePanel';
import { canSwitchAgents, useSkillAccess, useSkillCenter } from './useSkillCenter';

const styles = stylex.create({
  bar: {
    alignItems: 'center',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    display: 'flex',
    flex: 'none',
    flexWrap: 'wrap',
    gap: 8,
    paddingBlock: 10,
    paddingInline: 20,
  },
  menu: {
    maxHeight: 'min(480px, 70vh)',
    overflowY: 'auto',
    width: 280,
  },
});

/** What can be done to every picked skill at once. */
const BulkBar = ({
  assistants,
  cards,
  onDone,
}: {
  assistants: Assistant[];
  cards: SkillCardData[];
  onDone: () => void;
}) => {
  const { t } = useTranslation(['setting', 'common']);
  const access = useSkillAccess();
  const [syncing, setSyncing] = useState(false);
  const shared = sharedAccess(cards);
  const targets = syncTargets(cards);
  const waiting = targets.dirs.length + targets.ids.length;
  const onDelete = useDeleteSkills(cards, onDone);

  const sync = async () => {
    setSyncing(true);
    try {
      if (targets.dirs.length > 0) await access.upload({ dirs: targets.dirs });
      if (targets.ids.length > 0) await access.download({ ids: targets.ids });
    } finally {
      setSyncing(false);
    }
  };
  const setAssistant = async (id: string, on: boolean) => {
    // One by one: each may have to upload its folder first.
    for (const card of cards)
      if (card.assistantIds.includes(id) !== on) await access.setAssistant(card, id, on);
  };

  return (
    <div {...stylex.props(styles.bar)}>
      <Text style={{ flex: 1 }}>{t('skillCenter.bulk.picked', { count: cards.length })}</Text>
      <Popover
        placement={'topRight'}
        trigger={'click'}
        content={
          <div {...stylex.props(styles.menu)}>
            <AccessSwitches
              agents={shared.agents}
              assistantIds={shared.assistantIds}
              assistants={assistants.filter(({ mine }) => mine)}
              disabled={!cards.every(canSwitchAgents)}
              onAssistant={setAssistant}
              onLocalAgent={(id, on) => access.setLocalAgent(cards, id, on)}
            />
          </div>
        }
      >
        <Button disabled={cards.length === 0} variant={'secondary'}>
          {t('skillCenter.bulk.access')}
        </Button>
      </Popover>
      {waiting > 0 && (
        <Button
          icon={RefreshCwIcon}
          loading={syncing}
          variant={'secondary'}
          onClick={() => void sync()}
        >
          {t('skillCenter.bulk.sync', { count: waiting })}
        </Button>
      )}
      <Button danger disabled={!onDelete} variant={'secondary'} onClick={onDelete}>
        {t('common:delete')}
      </Button>
      <Button type={'text'} onClick={onDone}>
        {t('skillCenter.bulk.done')}
      </Button>
    </div>
  );
};

/** Every skill of the space and of this computer (`/skills`). */
const LibraryPage = () => {
  const { t } = useTranslation('setting');
  const { cards, error, loading, retry, sync } = useSkillCenter();
  const assistants = useAssistants();
  const run = useSkillSyncRun();
  const { allowed: canEdit } = usePermission('edit_own_content');
  const [keyword, setKeyword] = useState('');
  const [layout, setLayout] = useSkillLayout();
  const [picked, setPicked] = useState<ReadonlySet<string>>();
  const [params, setParams] = useSearchParams();
  const panel = usePanel();

  const counts = countFilters(cards);
  const asked = params.get(FILTER_PARAM) as SkillFilter;
  // One that emptied while it was open stays, so the last card does not throw the page around.
  const filter = SKILL_FILTERS.includes(asked) ? asked : 'all';
  const setFilter = (next: SkillFilter) =>
    setParams(
      (prev) => {
        const search = new URLSearchParams(prev);
        if (next === 'all') search.delete(FILTER_PARAM);
        else search.set(FILTER_PARAM, next);
        return search;
      },
      { replace: true },
    );

  const shown = cards.filter((card) => matchesFilter(card, filter) && matchesSkill(card, keyword));
  const open = picked ? undefined : findSkillCard(cards, panel.current);
  const mine = assistants.filter((assistant) => assistant.mine);

  const toggle = (key: string) =>
    setPicked((current = new Set()) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const body = () => {
    if (loading)
      return (
        <DelayedFallback>
          <ListSkeleton />
        </DelayedFallback>
      );
    if (error) return <AsyncError error={error} variant={'page'} onRetry={() => void retry()} />;
    if (cards.length === 0)
      return (
        <Center gap={16} paddingBlock={96}>
          <Empty description={t('skillCenter.empty.library')} icon={SkillsIcon} />
          <WorkspaceLink to={SKILL_INSTALL_PATH}>
            <Button tabIndex={-1} type={'primary'}>
              {t('skillCenter.nav.install')}
            </Button>
          </WorkspaceLink>
        </Center>
      );
    if (shown.length === 0)
      return (
        <Center paddingBlock={64}>
          <Text type={'secondary'}>{t('skillSync.pending.noMatch')}</Text>
        </Center>
      );
    return (
      <SkillGrid layout={layout}>
        {shown.map((card) => (
          <SkillTile
            action={canEdit && <CardAction card={card} onOpen={() => panel.show(card.key)} />}
            current={open?.key === card.key}
            description={card.description}
            key={card.key}
            layout={layout}
            name={card.name}
            picked={picked?.has(card.key) ?? (picked ? false : undefined)}
            status={<StatusLabel card={card} />}
            title={card.title}
            users={
              <>
                <AgentIcons
                  agents={card.agents}
                  assistantIds={card.assistantIds}
                  assistants={assistants}
                />
                {canEdit && !picked && !isEverywhere(card, mine) && (
                  <AccessMenu assistants={assistants} card={card} />
                )}
              </>
            }
            onOpen={() => (picked ? toggle(card.key) : panel.toggle(card.key))}
          />
        ))}
      </SkillGrid>
    );
  };

  return (
    <PageFrame
      count={loading ? undefined : cards.length}
      title={t('skillCenter.nav.library')}
      footer={
        picked && (
          <BulkBar
            assistants={assistants}
            cards={cards.filter(({ key }) => picked.has(key))}
            onDone={() => setPicked(undefined)}
          />
        )
      }
      panel={
        <SidePanel open={!!open} onClose={panel.close}>
          {open && (
            <SkillPanel
              assistants={assistants}
              card={open}
              key={panel.current}
              onClose={panel.close}
            />
          )}
        </SidePanel>
      }
    >
      <Flexbox gap={12}>
        <Toolbar
          keyword={keyword}
          layout={layout}
          onKeywordChange={setKeyword}
          onLayoutChange={setLayout}
        >
          {sync.available && (
            <WorkspaceLink to={SKILL_SYNC_PATH}>
              <Button tabIndex={-1} variant={'secondary'}>
                {counts.decide > 0 ? (
                  <Flexbox horizontal align={'center'} gap={8}>
                    <WarningDot />
                    {t('skillSync.nav.decide', { count: counts.decide })}
                  </Flexbox>
                ) : (
                  t('skillSync.page.title')
                )}
              </Button>
            </WorkspaceLink>
          )}
          {counts.changes > 0 && (
            <Button
              icon={RefreshCwIcon}
              loading={run.running}
              variant={'secondary'}
              onClick={() => run.syncNow()}
            >
              {t('skillCenter.syncAll', { count: counts.changes })}
            </Button>
          )}
          {canEdit && cards.length > 1 && !picked && (
            <Button
              icon={SquareCheckIcon}
              variant={'secondary'}
              onClick={() => {
                panel.close();
                setPicked(new Set());
              }}
            >
              {t('skillCenter.bulk.pick')}
            </Button>
          )}
        </Toolbar>
        {sync.available && cards.length > 0 && (
          <Chips
            value={filter}
            items={SKILL_FILTERS.filter(
              (key) => key === 'all' || key === filter || counts[key] > 0,
            ).map((key) => ({ count: counts[key], key, label: t(`skillCenter.filter.${key}`) }))}
            onChange={setFilter}
          />
        )}
        {body()}
      </Flexbox>
    </PageFrame>
  );
};

LibraryPage.displayName = 'SkillLibraryPage';

export default LibraryPage;
