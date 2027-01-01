'use client';

import { Block, Button, Flexbox, Icon, SortableList, Text, toast } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  FileSearchIcon,
  PencilIcon,
  PlusIcon,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import { MemoryRulesBodySkeleton } from '@/components/Skeleton/MemoryRules';
import { ICON_SIZE } from '@/const/iconSize';
import NavHeader from '@/features/NavHeader';
import { SelfLearningLabOff, useSelfLearningSurface } from '@/features/SelfLearning/SurfaceGate';
import WideScreenContainer from '@/features/WideScreenContainer';
import {
  expertiseService,
  type RuleItem,
  type RulesOverview,
  type UpdateRuleInput,
} from '@/services/expertise';
import { expertiseActions } from '@/store/expertise';
import { sx } from '@/styles/sx';

import { createComposeRuleModal } from './ComposeModal';
import DetailPanel from './DetailPanel';
import { createDistillModal } from './DistillModal';
import { createGroupModal } from './GroupModal';
import GroupSection from './GroupSection';
import { useRules } from './hooks';
import {
  findMove,
  mergedIntoId,
  nextRunsSort,
  type RunsSort,
  sectionsByOwner,
  sortByRuns,
} from './labels';
import PartSwitcher from './PartSwitcher';
import { buildRuleMenu } from './ruleMenu';
import RuleRow from './RuleRow';
import RulesOnboarding, { type RulesOnboardingAgents } from './RulesOnboarding';
import { styles } from './styles';
import { useJudgeDirections } from './useJudgeDirections';

/**
 * Self-evolving, as one sheet per part: a switcher above it picks the reviewer's own rules (the
 * default) or what one agent learned by itself. Within the part, groups are full-width section
 * rows and lessons draggable lines under them; the archive sits at the foot and the selected one
 * opens as a document on the right.
 *
 * Both parts are the same thing underneath — lessons in expertise domains, injected into runs —
 * so they share every control. What differs is reach: a rule of the reviewer's reaches every run,
 * an agent's lesson only that agent's, so a lesson can only be moved or merged within its part.
 *
 * The sheet is a local replica: a reload paints the last one and revalidates it in the
 * background. Every write goes through the service and then re-reads the list; the drag reorder,
 * the effect / direction switches and archive / restore land on the replica at once and roll back
 * if the call fails.
 */
const MemoryRules = () => {
  const { t } = useTranslation('memory');
  const { enabled, ready } = useSelfLearningSurface();
  const { data, error, isConfirmed, isLoading, settled } = useRules(enabled);
  const [selectedId, setSelectedId] = useState<string>();
  const [titleEditing, setTitleEditing] = useState(false);
  const [mergeFrom, setMergeFrom] = useState<string>();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  // Folded by default: the nightly upkeep archives too, so this can outgrow the rules in force.
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [partKey, setPartKey] = useState('mine');
  const [runsSort, setRunsSort] = useState<RunsSort>(null);

  const groups = useMemo(() => data?.groups ?? [], [data]);
  const sections = useMemo(() => sectionsByOwner(groups), [groups]);
  // The part on screen: the switcher above the sheet picks one, "My rules" by default.
  const part = sections.find((section) => section.key === partKey) ?? sections[0];
  // Which part each group belongs to, so moves and merges never cross from one reach to another.
  const sectionOf = useMemo(
    () =>
      new Map(
        sections.flatMap((section) => section.groups.map((g) => [g.domain.id, section] as const)),
      ),
    [sections],
  );
  const sameSection = (domainId: string) => sectionOf.get(domainId)?.groups ?? [];
  const all = useMemo(() => groups.flatMap((group) => group.rules), [groups]);
  const live = useMemo(() => all.filter((rule) => rule.status === 'active'), [all]);
  const selected = all.find((rule) => rule.id === selectedId);
  const partRules = useMemo(() => part.groups.flatMap((group) => group.rules), [part]);
  const partLive = useMemo(() => partRules.filter((rule) => rule.status === 'active'), [partRules]);
  const partArchived = useMemo(
    () => partRules.filter((rule) => rule.status === 'retired'),
    [partRules],
  );
  // A restored sheet may be last session's empty one: only the server's answer can say "empty".
  const isEmpty = isConfirmed && !error && all.length === 0;

  // Display numbers follow the sheet order of the part on screen, not the per-group `P-nn` codes,
  // which restart in every group and would repeat down the page.
  const codes = useMemo(() => {
    const map = new Map<string, string>();
    let n = 0;
    for (const rule of [...partLive, ...partArchived])
      map.set(rule.id, `R${String(++n).padStart(2, '0')}`);
    return map;
  }, [partLive, partArchived]);

  const ruleCount = live.filter((rule) => sectionOf.get(rule.domainId)?.key === 'mine').length;
  const lessonCount = live.length - ruleCount;
  // "My rules" with nothing in it is the reviewer's first screen there, not an empty table.
  const mineOnboarding = isConfirmed && !error && part.key === 'mine' && part.groups.length === 0;
  const agentSections = sections.filter((section) => section.owner.kind === 'agent');
  const onboardingAgents: RulesOnboardingAgents | undefined =
    agentSections.length > 0 && agentSections[0].owner.kind === 'agent'
      ? {
          agentCount: agentSections.length,
          lessonCount,
          name: agentSections[0].owner.agent.title || t('rules.owner.untitledAgent'),
          onOpen: () => switchPart(agentSections[0].key),
        }
      : undefined;

  // Only rules the server confirmed lack a direction: a restored sheet may predate a judging.
  useJudgeDirections(
    enabled && isConfirmed,
    live.filter((rule) => !rule.direction).map((rule) => rule.id),
    expertiseActions.refreshRules,
  );

  // A selection or a merge in progress belongs to the part it started in; switching drops both,
  // so a merge can only ever pick a target within its own part.
  const switchPart = (key: string) => {
    setPartKey(key);
    setSelectedId(undefined);
    setTitleEditing(false);
    setMergeFrom(undefined);
  };

  const refresh = () => expertiseActions.refreshRules();

  const patchRule =
    (id: string, patch: Partial<RuleItem>) =>
    (current: RulesOverview): RulesOverview => ({
      ...current,
      groups: current.groups.map((group) => ({
        ...group,
        rules: group.rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
      })),
    });

  // Optimistic writes must not outlive a failed request: re-read the server's truth and say so.
  const recover = async (error: unknown) => {
    console.error('[MemoryRules] write failed:', error);
    toast.error(t('rules.saveFailed'));
    await refresh();
  };

  /** Resolves to whether the change was saved, so callers keep unsaved input on failure. */
  const updateRule = async (id: string, patch: UpdateRuleInput) => {
    try {
      const local: Partial<RuleItem> = {
        ...(patch.enforcement && { enforcement: patch.enforcement }),
        ...(patch.direction && { direction: patch.direction }),
      };
      await expertiseActions.patchRules(patchRule(id, local), () =>
        expertiseService.updateRule(id, patch),
      );
      await refresh();
      return true;
    } catch (error) {
      await recover(error);
      return false;
    }
  };

  const reorder = async (domainId: string, items: RuleItem[]) => {
    const previous = (groups.find((group) => group.domain.id === domainId)?.rules ?? [])
      .filter((rule) => rule.status === 'active')
      .map((rule) => rule.id);
    const move = findMove(
      previous,
      items.map((rule) => rule.id),
    );
    if (!move) return;
    try {
      await expertiseActions.patchRules(
        (current) => ({
          ...current,
          groups: current.groups.map((group) =>
            group.domain.id === domainId
              ? { ...group, rules: [...items, ...group.rules.filter((r) => r.status !== 'active')] }
              : group,
          ),
        }),
        () => expertiseService.reorderRule(domainId, move.id, move.beforeId),
      );
      await refresh();
    } catch (error) {
      await recover(error);
    }
  };

  /** Every list mutation: re-read after it, and on failure say so and show what is saved. */
  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await refresh();
    } catch (error) {
      await recover(error);
    }
  };

  const handlers = {
    archive: (id: string) =>
      void run(() =>
        expertiseActions.patchRules(patchRule(id, { status: 'retired' }), () =>
          expertiseService.archiveRule(id),
        ),
      ),
    // Rewording opens the document with the title already in edit mode.
    edit: (id: string) => {
      setSelectedId(id);
      setTitleEditing(true);
    },
    merge: (id: string) => setMergeFrom(id),
    move: (id: string, domainId: string) =>
      void run(async () => {
        const moved = await expertiseService.moveRule(id, domainId);
        if (moved && selectedId === id) setSelectedId(moved.id);
      }),
    restore: (id: string) =>
      void run(() =>
        expertiseActions.patchRules(patchRule(id, { status: 'active' }), () =>
          expertiseService.restoreRule(id),
        ),
      ),
  };

  const select = (id: string) => {
    setTitleEditing(false);
    if (mergeFrom && mergeFrom !== id) {
      // Only a rule still in force can absorb another; archived rows are not targets, and a
      // lesson cannot be folded into one with a different reach.
      const into = all.find((rule) => rule.id === id);
      const from = all.find((rule) => rule.id === mergeFrom);
      if (into?.status !== 'active') return;
      if (!from || sectionOf.get(into.domainId) !== sectionOf.get(from.domainId)) return;
      const target = id;
      const source = mergeFrom;
      // Leave merge mode whatever the outcome, so a failure does not strand the page in it.
      setMergeFrom(undefined);
      void run(async () => {
        await expertiseService.mergeRules(source, target);
        setSelectedId(target);
      });
      return;
    }
    setSelectedId(selectedId === id ? undefined : id);
  };

  // Distilling files into the part on screen, like writing: its groups, and a new group only in
  // the reviewer's own part (a new group always mounts on the reviewer).
  const distill = () =>
    createDistillModal({
      canOpenGroup: part.key === 'mine',
      groups: part.groups,
      onDone: (ids) => {
        if (ids[0]) setSelectedId(ids[0]);
        void refresh();
      },
    });

  // Writing files into the part on screen: the header offers its groups, a group's `+` that group.
  const compose = (defaultGroupId?: string) =>
    createComposeRuleModal({
      canOpenGroup: part.key === 'mine',
      defaultGroupId,
      groups: part.groups,
      onCreated: (id) => {
        setSelectedId(id);
        void refresh();
      },
    });

  const openGroupModal = (group?: (typeof groups)[number]) =>
    createGroupModal({ group, onDone: () => void refresh() });

  const renderRow = (rule: RuleItem) => (
    <RuleRow
      active={rule.id === selectedId}
      code={codes.get(rule.id) ?? ''}
      draggable={!runsSort}
      menu={buildRuleMenu(t, rule, sameSection(rule.domainId), handlers)}
      rule={rule}
      taughtToAgent={part.owner.kind === 'agent'}
      archivedInto={(() => {
        const into = mergedIntoId(rule);
        return into ? (all.find((r) => r.id === into)?.title ?? into) : null;
      })()}
      onDirection={(direction) => void updateRule(rule.id, { direction })}
      onEnforcement={(enforcement) => void updateRule(rule.id, { enforcement })}
      onSelect={() => select(rule.id)}
    />
  );

  const renderGroup = (group: (typeof groups)[number]) => {
    const items = group.rules.filter((rule) => rule.status === 'active');
    const isCollapsed = Boolean(collapsed[group.domain.id]);
    return (
      <div key={group.domain.id}>
        <GroupSection
          collapsed={isCollapsed}
          count={items.length}
          group={group}
          menu={[
            {
              disabled: true,
              key: 'gate',
              label: (
                <span {...sx(styles.muted, { display: 'block', maxWidth: 280 })}>
                  {t('rules.group.gate', { gate: group.domain.domainFilter })}
                </span>
              ),
            },
            { type: 'divider' },
            {
              icon: <Icon icon={PencilIcon} />,
              key: 'rename',
              label: t('rules.actions.renameGroup'),
              onClick: () => openGroupModal(group),
            },
          ]}
          onToggle={() => setCollapsed((c) => ({ ...c, [group.domain.id]: !c[group.domain.id] }))}
          onWrite={() => compose(group.domain.id)}
        />
        {isCollapsed ? null : items.length === 0 ? (
          <div {...sx(styles.muted, { padding: '10px 8px' })}>{t('rules.group.empty')}</div>
        ) : (
          <SortableList
            gap={0}
            items={sortByRuns(items, runsSort)}
            renderItem={renderRow}
            // A sorted view is not the reviewer's order, so it cannot be dragged into one.
            onChange={(next) => {
              if (!runsSort) void reorder(group.domain.id, next);
            }}
          />
        )}
      </div>
    );
  };

  if (!enabled) {
    return (
      <Flexbox height={'100%'} width={'100%'}>
        <NavHeader />
        {/* The Labs preference arrives with the user state; wait for it instead of flashing Labs. */}
        {ready && <SelfLearningLabOff />}
      </Flexbox>
    );
  }

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader />
      <Flexbox horizontal flex={1} height={'100%'} width={'100%'}>
        <Flexbox className={stylex.props(styles.body).className}>
          {/* Full width: with direction, effect, check and count columns the sheet needs the
              room, and a centred reading column only squeezed the rule text. */}
          <WideScreenContainer fullWidth gap={18} paddingBlock={'24px 96px'} paddingInline={32}>
            <Flexbox
              horizontal
              align={'flex-start'}
              gap={16}
              justify={'space-between'}
              paddingInline={8}
            >
              <Flexbox gap={4}>
                <Text fontSize={26} weight={700}>
                  {t('rules.title')}
                </Text>
                {/* A count of zero says nothing; with no rules yet, only what agents learned. */}
                {!isEmpty && (
                  <Text type={'secondary'}>
                    {ruleCount > 0
                      ? t('rules.subtitle', { lessons: lessonCount, rules: ruleCount })
                      : t('rules.subtitleAgentsOnly', { lessons: lessonCount })}
                  </Text>
                )}
              </Flexbox>
              {/* One primary action. Writing a rule also opens the group when the reviewer has
                  none, so a separate "new group" button would be a second way to start. */}
              {!mineOnboarding && (
                <Flexbox horizontal gap={8}>
                  <Button icon={<Icon icon={FileSearchIcon} />} onClick={distill}>
                    {t('rules.actions.distill')}
                  </Button>
                  <Button
                    icon={<Icon icon={PlusIcon} />}
                    variant={'primary'}
                    onClick={() => compose()}
                  >
                    {t('rules.actions.write')}
                  </Button>
                </Flexbox>
              )}
            </Flexbox>

            {mergeFrom && (
              <Block gap={4} padding={12} variant={'filled'}>
                <Text fontSize={13}>
                  {t('rules.merge.banner', {
                    title: all.find((rule) => rule.id === mergeFrom)?.title ?? '',
                  })}
                </Text>
                <Flexbox horizontal>
                  <Button size={'small'} onClick={() => setMergeFrom(undefined)}>
                    {t('rules.merge.cancel')}
                  </Button>
                </Flexbox>
              </Block>
            )}

            <AsyncBoundary
              data={settled}
              error={error}
              errorVariant={'page'}
              isEmpty={isEmpty}
              isLoading={isLoading}
              loading={<MemoryRulesBodySkeleton />}
              empty={
                <RulesOnboarding
                  backlogRounds={data?.backlogRounds}
                  onDistill={distill}
                  onWrite={() => compose()}
                />
              }
              onRetry={() => void refresh()}
            >
              <div>
                {/* Whose sheet this is: the reviewer's own rules, or one agent's lessons. Only
                    shown once some agent has learned something, so there is a choice to make. */}
                {sections.length > 1 && (
                  <Flexbox paddingBlock={'0 12px'} paddingInline={8}>
                    <PartSwitcher sections={sections} value={part.key} onChange={switchPart} />
                  </Flexbox>
                )}
                {!mineOnboarding && (
                  <div {...stylex.props(styles.grid, styles.thead)}>
                    <span />
                    <span>{t('rules.columns.code')}</span>
                    <span>{t('rules.columns.rule')}</span>
                    <span>{t('rules.columns.direction')}</span>
                    <span>{t('rules.columns.enforcement')}</span>
                    <span>{t('rules.columns.method')}</span>
                    <button
                      aria-pressed={runsSort !== null}
                      title={t(`rules.columns.runsSort.${runsSort ?? 'off'}`)}
                      type={'button'}
                      {...stylex.props(
                        styles.sortHeader,
                        runsSort !== null && styles.sortHeaderActive,
                      )}
                      onClick={() => setRunsSort(nextRunsSort(runsSort))}
                    >
                      {t('rules.columns.runs')}
                      {runsSort && (
                        <Icon icon={runsSort === 'desc' ? ArrowDownIcon : ArrowUpIcon} />
                      )}
                    </button>
                    <span />
                  </div>
                )}
                {/* The reviewer's part shows even before it holds anything: it is where they
                    learn that their rejections become rules. */}
                {mineOnboarding ? (
                  <RulesOnboarding
                    inline
                    agents={onboardingAgents}
                    backlogRounds={data?.backlogRounds}
                    onDistill={distill}
                    onWrite={() => compose()}
                  />
                ) : (
                  part.groups.map(renderGroup)
                )}
                {partArchived.length > 0 && (
                  <>
                    <button
                      aria-expanded={archiveOpen}
                      {...stylex.props(styles.divider)}
                      type={'button'}
                      onClick={() => setArchiveOpen((open) => !open)}
                    >
                      <span {...stylex.props(styles.chevron, archiveOpen && styles.chevronOpen)}>
                        <Icon icon={ChevronRightIcon} size={ICON_SIZE.xs} />
                      </span>
                      {t('rules.archived.group', { count: partArchived.length })}
                    </button>
                    {archiveOpen && (
                      <SortableList
                        gap={0}
                        items={sortByRuns(partArchived, runsSort)}
                        renderItem={renderRow}
                        onChange={() => {}}
                      />
                    )}
                  </>
                )}
              </div>
            </AsyncBoundary>
          </WideScreenContainer>
        </Flexbox>
        {all.length > 0 && (
          <DetailPanel
            code={selected ? codes.get(selected.id) : undefined}
            group={groups.find((group) => group.domain.id === selected?.domainId)}
            groups={groups}
            rule={selected}
            titleEditing={titleEditing}
            menu={
              selected ? buildRuleMenu(t, selected, sameSection(selected.domainId), handlers) : []
            }
            onTitleEditing={setTitleEditing}
            onClose={() => {
              setSelectedId(undefined);
              setTitleEditing(false);
            }}
            onUpdate={(patch) =>
              selected ? updateRule(selected.id, patch) : Promise.resolve(false)
            }
          />
        )}
      </Flexbox>
    </Flexbox>
  );
};

export default MemoryRules;
