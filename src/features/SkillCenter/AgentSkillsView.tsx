'use client';

import { Button, Center, Empty, Flexbox, Switch, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { PlusIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import AsyncError from '@/components/AsyncError';
import ListSkeleton from '@/components/ListSkeleton';
import PublishedTime from '@/components/PublishedTime';
import DelayedFallback from '@/components/Skeleton/Delayed';
import { openPromoteAgentOwnedSkillModal } from '@/features/AgentOwnedSkillModal/loader';
import { usePermission } from '@/hooks/usePermission';
import { useToolStore } from '@/store/tool';
import { agentSkillsSelectors } from '@/store/tool/selectors';

import AgentIcons from './AgentIcons';
import OwnSkillPanel from './OwnSkillPanel';
import PageFrame from './PageFrame';
import { installPathFor } from './paths';
import PickerPanel from './PickerPanel';
import { SidePanel } from './SidePanel';
import { findSkillCard, matchesSkill, type SkillCardData } from './skillCards';
import SkillPanel from './SkillPanel';
import { SkillGrid, SkillTile } from './SkillTile';
import StatusLabel from './StatusLabel';
import Toolbar, { useSkillLayout } from './Toolbar';
import { type Assistant, type OwnSkill, useAssistants, useSwitchAssistant } from './useAssistants';
import { usePanel } from './usePanel';
import { canSwitchAgents, useSkillCenter } from './useSkillCenter';

/** What the panel's address holds while skills are being picked. */
const PICKING = 'add';

const Section = ({
  children,
  desc,
  title,
}: {
  children: ReactNode;
  desc?: string;
  title: string;
}) => (
  <Flexbox gap={12}>
    <Flexbox horizontal align={'baseline'} gap={10} wrap={'wrap'}>
      <Text as={'h2'} fontSize={14} style={{ margin: 0 }} weight={600}>
        {title}
      </Text>
      {desc && (
        <Text fontSize={12} type={'secondary'}>
          {desc}
        </Text>
      )}
    </Flexbox>
    {children}
  </Flexbox>
);

interface AgentSkillsViewProps {
  /** Set for an assistant, which can also have skills of its own. */
  assistant?: Assistant;
  desc: string;
  has: (card: SkillCardData) => boolean;
  icon: ReactNode;
  id: string;
  /** Why the switch of a skill cannot be moved here. */
  lockedReason?: (card: SkillCardData) => string | undefined;
  name: string;
  onSwitch: (card: SkillCardData, on: boolean) => Promise<unknown>;
  own?: OwnSkill[];
}

/** The skills one agent can use, each with its switch, and the way to give it more. */
const AgentSkillsView = ({
  assistant,
  desc,
  has,
  icon,
  id,
  lockedReason,
  name,
  onSwitch,
  own = [],
}: AgentSkillsViewProps) => {
  const { t } = useTranslation(['setting', 'chat']);
  const { cards, error, loading, retry } = useSkillCenter();
  const assistants = useAssistants();
  const switchAssistant = useSwitchAssistant();
  const inWorkspace = !!useActiveWorkspaceId();
  const { allowed } = usePermission('edit_own_content');
  const [keyword, setKeyword] = useState('');
  const [layout, setLayout] = useSkillLayout();
  const [switching, setSwitching] = useState<string>();
  // One switched off keeps its place until the page is left, so it can be switched back on.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const panel = usePanel();

  const canEdit = allowed && (!assistant || assistant.mine);
  const count = cards.filter(has).length + own.length;
  const listed = cards.filter(
    (card) => (has(card) || kept.has(card.key)) && matchesSkill(card, keyword),
  );
  const ownShown = own.filter((skill) =>
    matchesSkill(
      { ...skill, description: skill.description ?? undefined, title: skill.title ?? '' },
      keyword,
    ),
  );
  const picking = panel.current === PICKING;
  const openOwn = own.find((skill) => skill.id === panel.current);
  const openCard = openOwn ? undefined : findSkillCard(cards, panel.current);

  const change = async (card: SkillCardData, on: boolean) => {
    setKept((current) => new Set(current).add(card.key));
    setSwitching(card.key);
    try {
      return await onSwitch(card, on);
    } finally {
      setSwitching(undefined);
    }
  };

  const promote = (skill: OwnSkill) =>
    void openPromoteAgentOwnedSkillModal({
      agentId: skill.agentId,
      inWorkspace,
      name: skill.title || skill.name,
      onPromoted: () => {
        panel.close();
        // It keeps working for the assistant that wrote it, now as a skill of the library.
        const promoted = agentSkillsSelectors
          .getAgentSkills(useToolStore.getState())
          .find(({ id: skillId }) => skillId === skill.id);
        if (promoted) void switchAssistant(promoted.identifier, skill.agentId, true);
      },
      skillId: skill.id,
    });

  const body = () => {
    if (loading)
      return (
        <DelayedFallback>
          <ListSkeleton />
        </DelayedFallback>
      );
    if (error) return <AsyncError error={error} variant={'page'} onRetry={() => void retry()} />;
    if (count === 0 && listed.length === 0 && !keyword)
      return (
        <Center gap={16} paddingBlock={96}>
          <Empty description={t('skillCenter.empty.agent', { name })} icon={SkillsIcon} />
          {canEdit && (
            <Button icon={PlusIcon} type={'primary'} onClick={() => panel.show(PICKING)}>
              {t('skillCenter.picker.open')}
            </Button>
          )}
        </Center>
      );
    if (listed.length + ownShown.length === 0)
      return (
        <Center paddingBlock={64}>
          <Text type={'secondary'}>{t('skillSync.pending.noMatch')}</Text>
        </Center>
      );
    return (
      <Flexbox gap={28}>
        {ownShown.length > 0 && (
          <Section desc={t('skillCenter.own.desc')} title={t('skillCenter.own.title')}>
            <SkillGrid layout={layout}>
              {ownShown.map((skill) => (
                <SkillTile
                  current={openOwn?.id === skill.id}
                  description={skill.description}
                  key={skill.id}
                  layout={layout}
                  name={skill.name}
                  title={skill.title || skill.name}
                  action={
                    canEdit && (
                      <Button size={'small'} variant={'secondary'} onClick={() => promote(skill)}>
                        {t('chat:agentOwnedSkill.action.promote')}
                      </Button>
                    )
                  }
                  status={
                    <Text ellipsis fontSize={12} type={'secondary'}>
                      {!!skill.latestVersion && (
                        <>{t('skillCenter.own.version', { version: skill.latestVersion })} · </>
                      )}
                      {t('agentSkillDetail.updatedAt')}{' '}
                      <PublishedTime
                        date={new Date(skill.updatedAt).toISOString()}
                        style={{ color: 'inherit' }}
                      />
                    </Text>
                  }
                  onOpen={() => panel.toggle(skill.id)}
                />
              ))}
            </SkillGrid>
          </Section>
        )}
        {listed.length > 0 && (
          <Section desc={desc} title={t('skillCenter.fromLibrary.title')}>
            <SkillGrid layout={layout}>
              {listed.map((card) => {
                const on = has(card);
                const locked = lockedReason?.(card);
                return (
                  <SkillTile
                    current={openCard?.key === card.key}
                    description={card.description}
                    key={card.key}
                    layout={layout}
                    name={card.name}
                    off={!on}
                    status={<StatusLabel card={card} />}
                    title={card.title}
                    action={
                      canEdit && (
                        <span title={locked}>
                          <Switch
                            aria-label={card.title}
                            checked={on}
                            disabled={!!locked || !canSwitchAgents(card)}
                            loading={switching === card.key}
                            onChange={(next) => void change(card, next)}
                          />
                        </span>
                      )
                    }
                    users={
                      <AgentIcons
                        agents={card.agents}
                        assistantIds={card.assistantIds}
                        assistants={assistants}
                      />
                    }
                    onOpen={() => panel.toggle(card.key)}
                  />
                );
              })}
            </SkillGrid>
          </Section>
        )}
      </Flexbox>
    );
  };

  const panelBody = () => {
    if (picking)
      return (
        <PickerPanel
          cards={cards}
          has={has}
          installPath={installPathFor(id)}
          name={name}
          needsUpload={!!assistant}
          onAdd={(card) => onSwitch(card, true)}
          onClose={panel.close}
        />
      );
    if (openOwn && assistant)
      return (
        <OwnSkillPanel
          assistant={assistant}
          key={openOwn.id}
          skill={openOwn}
          onClose={panel.close}
          onPromote={() => promote(openOwn)}
        />
      );
    if (openCard)
      return (
        <SkillPanel
          assistants={assistants}
          card={openCard}
          key={panel.current}
          onClose={panel.close}
        />
      );
  };

  return (
    <PageFrame
      count={loading ? undefined : count}
      icon={icon}
      title={name}
      panel={
        <SidePanel open={(picking && canEdit) || !!openOwn || !!openCard} onClose={panel.close}>
          {panelBody()}
        </SidePanel>
      }
    >
      <Flexbox gap={20}>
        <Toolbar
          keyword={keyword}
          layout={layout}
          action={
            canEdit && (
              <Button icon={PlusIcon} type={'primary'} onClick={() => panel.toggle(PICKING)}>
                {t('skillCenter.picker.open')}
              </Button>
            )
          }
          onKeywordChange={setKeyword}
          onLayoutChange={setLayout}
        />
        {body()}
      </Flexbox>
    </PageFrame>
  );
};

AgentSkillsView.displayName = 'AgentSkillsView';

export default AgentSkillsView;
