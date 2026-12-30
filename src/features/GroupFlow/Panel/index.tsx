'use client';

import type { ConversationContext } from '@lobechat/types';
import { ActionIcon, Flexbox, Modal, Tabs, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, ChevronLeftIcon, ChevronUpIcon, XIcon } from 'lucide-react';
import { memo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import WorksSection from '@/features/Conversation/WorkingSidebar/WorksSection';
import RightPanel from '@/features/RightPanel';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';
import { useDensityTokens } from '@/styles/density';
import { isMobileSurface } from '@/utils/mobileSurface';

import { type GroupPanelTab, useGroupPanelStore } from '../store';
import { type FlowRuns, useFlowRuns } from '../useFlowRuns';
import { countOutputs } from '../useOutputs';
import FlowTab from './FlowTab';
import OutputsTab from './OutputsTab';
import SettingsView from './SettingsView';
import StepDetail from './StepDetail';
import TimelineTab from './TimelineTab';

const styles = stylex.create({
  body: { overflowX: 'hidden', overflowY: 'auto', flex: '1', minHeight: 0 },
  header: {
    flex: 'none',
    paddingInline: '12px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
});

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
    if (!closedByUser.current && !isMobileSurface()) openTab('timeline');
  }, [isRunning, openTab, runId]);

  const asksToConfirm = latest?.hold === 'confirm';
  const wasRunning = useRef(false);
  useEffect(() => {
    if (asksToConfirm && wasRunning.current) {
      const { open: isOpen, tab, view } = useGroupPanelStore.getState();
      if (isOpen && tab === 'timeline' && view.type === 'tabs') openTab('outputs');
    }
    wasRunning.current = isRunning;
  }, [asksToConfirm, isRunning, openTab]);
};

const GroupPanelContent = memo<GroupPanelProps>(({ canEdit, context }) => {
  const { t } = useTranslation('agentGroup');
  const { headerHeight } = useDensityTokens();
  const { back, close, open, openStep, openTab, tab, view } = useGroupPanelStore();
  const flowRuns = useFlowRuns(context);
  useFollowRun(flowRuns);
  const steps = useAgentGroupStore(
    (s) => agentGroupByIdSelectors.groupById(context.groupId ?? '')(s)?.config?.flow?.steps,
  );

  const stepIndex =
    view.type === 'step' ? (steps?.findIndex((s) => s.id === view.stepId) ?? -1) : -1;
  const isStep = view.type === 'step' && stepIndex >= 0;
  const outputs = flowRuns.latest ? countOutputs(flowRuns.latest) : 0;

  const header = isStep ? (
    <>
      <ActionIcon icon={ChevronLeftIcon} size={'small'} title={t('panel.back')} onClick={back} />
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
    </>
  ) : view.type === 'settings' ? (
    <>
      <Text weight={500}>{t('settings.title')}</Text>
      <Flexbox flex={1} />
      <ActionIcon icon={XIcon} size={'small'} title={t('panel.close')} onClick={close} />
    </>
  ) : (
    <>
      <Tabs
        activeKey={tab}
        size={'small'}
        variant={'rounded'}
        items={[
          { key: 'flow', label: t('panel.flow') },
          { key: 'timeline', label: t('panel.timeline') },
          {
            key: 'outputs',
            label: outputs > 0 ? `${t('panel.outputs')} ${outputs}` : t('panel.outputs'),
          },
          { key: 'files', label: t('panel.files') },
        ]}
        onChange={(key) => openTab(key as GroupPanelTab)}
      />
      <Flexbox flex={1} />
      <ActionIcon icon={XIcon} size={'small'} title={t('panel.close')} onClick={close} />
    </>
  );

  return (
    <Flexbox data-testid={'group-panel'} height={'100%'} width={'100%'}>
      <Flexbox
        horizontal
        align={'center'}
        gap={6}
        height={headerHeight}
        {...stylex.props(styles.header)}
      >
        {header}
      </Flexbox>
      <Flexbox {...stylex.props(styles.body)}>
        {isStep ? (
          <StepDetail
            canEdit={canEdit}
            context={context}
            flowRuns={flowRuns}
            index={stepIndex}
            key={steps![stepIndex].id}
            step={steps![stepIndex]}
            steps={steps!}
          />
        ) : view.type === 'settings' ? (
          <SettingsView canEdit={canEdit} context={context} />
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
