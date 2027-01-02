'use client';

import type { ConversationContext } from '@lobechat/types';
import {
  ActionIcon,
  type ContextMenuItem,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Icon,
  Modal,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ChartNoAxesGanttIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronUpIcon,
  FileTextIcon,
  FolderIcon,
  type LucideIcon,
  PanelRightCloseIcon,
  PlusIcon,
  UserRoundIcon,
  UsersRoundIcon,
  WorkflowIcon,
  XIcon,
} from 'lucide-react';
import { memo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import WorkspaceTab from '@/features/Conversation/WorkingSidebar/WorkspaceTab';
import WorksSection from '@/features/Conversation/WorkingSidebar/WorksSection';
import RightPanel from '@/features/RightPanel';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';
import { useDensityTokens } from '@/styles/density';
import { isMobileSurface } from '@/utils/mobileSurface';

import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import {
  type GroupPanelPage,
  type GroupPanelTab,
  memberOfTab,
  memberTab,
  useGroupPanelStore,
} from '../store';
import { type FlowRuns, useFlowRuns } from '../useFlowRuns';
import { countOutputs } from '../useOutputs';
import FlowTab from './FlowTab';
import MemberTab from './MemberTab';
import OutputsTab from './OutputsTab';
import ProfileTab from './ProfileTab';
import StepDetail from './StepDetail';
import TimelineTab from './TimelineTab';

const styles = stylex.create({
  body: { overflowX: 'hidden', overflowY: 'auto', flex: '1', minHeight: 0 },
  header: { flex: 'none', minWidth: 0, paddingInline: '6px' },
  stepHeader: {
    position: 'sticky',
    zIndex: 1,
    insetBlockStart: 0,
    flex: 'none',
    height: '40px',
    paddingInline: '8px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgContainer,
  },
  tabs: {
    'scrollbarWidth': 'none',
    'overflowX': 'auto',
    'display': 'flex',
    'gap': '2px',
    'alignItems': 'center',
    'minWidth': 0,
    '::-webkit-scrollbar': { display: 'none' },
  },
  tabsArea: { flex: '1', minWidth: 0 },
});

const PAGES: { icon: LucideIcon; key: GroupPanelPage }[] = [
  { icon: WorkflowIcon, key: 'flow' },
  { icon: ChartNoAxesGanttIcon, key: 'timeline' },
  { icon: FileTextIcon, key: 'outputs' },
  { icon: FolderIcon, key: 'files' },
  { icon: UsersRoundIcon, key: 'profile' },
];

interface GroupPanelProps {
  canEdit: boolean;
  context: ConversationContext;
}

/**
 * Follow the run: the timeline when it starts, the results when it waits for a
 * confirmation. Never against the user, who may have closed the panel or be
 * looking at something else in it.
 */
const useFollowRun = ({ latest }: FlowRuns) => {
  const seen = useRef<string>(undefined);
  const closedByUser = useRef(false);
  const open = useGroupPanelStore((s) => s.open);
  const openTab = useGroupPanelStore((s) => s.openTab);
  const wasOpen = useRef(open);

  useEffect(() => {
    if (wasOpen.current && !open) closedByUser.current = true;
    wasOpen.current = open;
  }, [open]);

  const runId = latest?.id;
  const isRunning = latest?.status === 'running';
  useEffect(() => {
    if (!runId || !isRunning || seen.current === runId) return;
    seen.current = runId;
    const { openTabs } = useGroupPanelStore.getState();
    if (!closedByUser.current && openTabs.includes('timeline') && !isMobileSurface())
      openTab('timeline');
  }, [isRunning, openTab, runId]);

  const asksToConfirm = latest?.hold === 'confirm';
  const wasRunning = useRef(false);
  useEffect(() => {
    if (asksToConfirm && wasRunning.current) {
      const { open: isOpen, openTabs, tab } = useGroupPanelStore.getState();
      if (isOpen && tab === 'timeline' && openTabs.includes('outputs')) openTab('outputs');
    }
    wasRunning.current = isRunning;
  }, [asksToConfirm, isRunning, openTab]);
};

/** What is open in the panel, as tabs that come and go; the rest is behind the plus. */
const PanelTabs = memo<{ context: ConversationContext; outputs: number }>(
  ({ context, outputs }) => {
    const { t } = useTranslation(['agentGroup', 'chat']);
    const groupId = context.groupId ?? '';
    const { closeTab, keepTab, openTab, openTabs, tab: activeTab } = useGroupPanelStore();
    const agents = useAgentGroupStore(agentGroupByIdSelectors.groupAgents(groupId));
    const getName = useFlowPersonName(groupId);
    const stripRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
      stripRef.current
        ?.querySelector(`[data-tab-key="${CSS.escape(activeTab)}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [activeTab]);

    // Someone who left the group, or belongs to another one, has no tab here.
    const isGone = (tab: GroupPanelTab) => {
      const agentId = memberOfTab(tab);
      return !!agentId && !agents.some((agent) => agent.id === agentId);
    };
    const tabs = openTabs.filter((tab) => !isGone(tab));

    const labelOf = (page: GroupPanelPage) =>
      page === 'outputs' && outputs > 0 ? `${t('panel.outputs')} ${outputs}` : t(`panel.${page}`);

    const contextMenu = (tab: GroupPanelTab): ContextMenuItem[] => [
      {
        key: 'close',
        label: t('workingPanel.tabs.close', { ns: 'chat' }),
        onClick: () => closeTab(tab),
      },
      {
        disabled: tabs.length < 2,
        key: 'closeOthers',
        label: t('workingPanel.tabs.closeOthers', { ns: 'chat' }),
        onClick: () => keepTab(tab),
      },
    ];

    const closedPages = PAGES.filter((page) => !tabs.includes(page.key));
    const closedMembers = agents.filter((agent) => !tabs.includes(memberTab(agent.id)));
    const menu: DropdownItem[] = [
      ...closedPages.map(({ icon, key }) => ({
        icon: <Icon icon={icon} />,
        key,
        label: t(`panel.${key}`),
        onClick: () => openTab(key),
      })),
      ...(closedMembers.length > 0
        ? [
            {
              children: closedMembers.map((agent) => ({
                icon: <FlowAvatar agentId={agent.id} groupId={groupId} size={18} />,
                key: agent.id,
                label: getName(agent.id),
                onClick: () => openTab(memberTab(agent.id)),
              })),
              icon: <Icon icon={UserRoundIcon} />,
              key: 'members',
              label: t('panel.members'),
            },
          ]
        : []),
    ];

    return (
      <Flexbox horizontal align={'center'} gap={4} {...stylex.props(styles.tabsArea)}>
        <div ref={stripRef} {...stylex.props(styles.tabs)}>
          {tabs.map((tab) => {
            const agentId = memberOfTab(tab);
            const page = PAGES.find((item) => item.key === tab);
            return (
              <WorkspaceTab
                active={tab === activeTab}
                closeLabel={t('workingPanel.tabs.close', { ns: 'chat' })}
                contextMenuItems={contextMenu(tab)}
                icon={page?.icon ?? UserRoundIcon}
                key={tab}
                label={agentId ? getName(agentId) : labelOf(tab as GroupPanelPage)}
                tabKey={tab}
                iconNode={
                  agentId ? <FlowAvatar agentId={agentId} groupId={groupId} size={16} /> : undefined
                }
                onClose={() => closeTab(tab)}
                onSelect={() => openTab(tab)}
              />
            );
          })}
        </div>
        {menu.length > 0 && (
          <DropdownMenu items={menu} placement={'bottomRight'}>
            <ActionIcon
              data-testid={'group-panel-add'}
              icon={PlusIcon}
              size={'small'}
              style={{ flex: 'none' }}
              title={t('workingPanel.openMenu.title', { ns: 'chat' })}
            />
          </DropdownMenu>
        )}
      </Flexbox>
    );
  },
);

PanelTabs.displayName = 'GroupPanelTabs';

const GroupPanelContent = memo<GroupPanelProps>(({ canEdit, context }) => {
  const { t } = useTranslation('agentGroup');
  const { headerHeight } = useDensityTokens();
  const { back, close, open, openStep, stepId, tab } = useGroupPanelStore();
  const flowRuns = useFlowRuns(context);
  useFollowRun(flowRuns);
  const group = useAgentGroupStore(agentGroupByIdSelectors.groupById(context.groupId ?? ''));
  const steps = group?.config?.flow?.steps;

  const memberId = memberOfTab(tab);
  const isMemberGone =
    !!memberId && !!group && !group.agents.some((agent) => agent.id === memberId);
  useEffect(() => {
    if (isMemberGone) useGroupPanelStore.getState().closeTab(tab);
  }, [isMemberGone, tab]);

  const stepIndex =
    tab === 'flow' && stepId ? (steps?.findIndex((step) => step.id === stepId) ?? -1) : -1;
  const outputs = flowRuns.latest ? countOutputs(flowRuns.latest) : 0;

  return (
    <Flexbox data-testid={'group-panel'} height={'100%'} width={'100%'}>
      <Flexbox
        horizontal
        align={'center'}
        gap={4}
        height={headerHeight}
        {...stylex.props(styles.header)}
      >
        <PanelTabs context={context} outputs={outputs} />
        <ActionIcon
          icon={isMobileSurface() ? XIcon : PanelRightCloseIcon}
          size={'small'}
          title={t('panel.close')}
          onClick={close}
        />
      </Flexbox>
      <Flexbox {...stylex.props(styles.body)}>
        {stepIndex >= 0 ? (
          <>
            <Flexbox horizontal align={'center'} gap={6} {...stylex.props(styles.stepHeader)}>
              <ActionIcon
                icon={ChevronLeftIcon}
                size={'small'}
                title={t('panel.back')}
                onClick={back}
              />
              <Text ellipsis weight={500}>
                {t('flow.step.titled', { number: stepIndex + 1, title: steps![stepIndex].title })}
              </Text>
              <Flexbox flex={1} />
              <ActionIcon
                disabled={stepIndex === 0}
                icon={ChevronUpIcon}
                size={'small'}
                title={t('flow.step.previous')}
                onClick={() => openStep(steps![stepIndex - 1].id)}
              />
              <ActionIcon
                disabled={stepIndex === steps!.length - 1}
                icon={ChevronDownIcon}
                size={'small'}
                title={t('flow.step.next')}
                onClick={() => openStep(steps![stepIndex + 1].id)}
              />
            </Flexbox>
            <StepDetail
              canEdit={canEdit}
              context={context}
              flowRuns={flowRuns}
              index={stepIndex}
              key={steps![stepIndex].id}
              step={steps![stepIndex]}
              steps={steps!}
            />
          </>
        ) : memberId ? (
          <MemberTab agentId={memberId} canEdit={canEdit} context={context} key={memberId} />
        ) : tab === 'profile' ? (
          <ProfileTab canEdit={canEdit} context={context} />
        ) : tab === 'flow' ? (
          <FlowTab canEdit={canEdit} context={context} flowRuns={flowRuns} />
        ) : tab === 'timeline' ? (
          <TimelineTab context={context} flowRuns={flowRuns} />
        ) : tab === 'outputs' ? (
          <OutputsTab context={context} flowRuns={flowRuns} />
        ) : (
          <WorksSection active={open} />
        )}
      </Flexbox>
    </Flexbox>
  );
});

GroupPanelContent.displayName = 'GroupPanelContent';

/** Everything about the group beside the conversation: its flow, a run, its results, its setup. */
const GroupPanel = memo<GroupPanelProps & { mobile?: boolean }>(({ mobile, ...props }) => {
  const open = useGroupPanelStore((s) => s.open);
  const close = useGroupPanelStore((s) => s.close);
  const openPanel = useGroupPanelStore((s) => s.toggle);

  if (!props.context.groupId) return null;

  if (mobile)
    return (
      <Modal
        allowFullscreen
        draggable={false}
        footer={null}
        height={'85%'}
        open={open}
        styles={{ body: { padding: 0 }, header: { display: 'none' } }}
        onCancel={close}
      >
        <GroupPanelContent {...props} />
      </Modal>
    );

  return (
    <RightPanel
      expandFollowsSelection
      defaultWidth={380}
      expand={open}
      maxWidth={640}
      minWidth={320}
      onExpandChange={(next) => (next ? !open && openPanel() : close())}
    >
      <GroupPanelContent {...props} />
    </RightPanel>
  );
});

GroupPanel.displayName = 'GroupPanel';

export default GroupPanel;
