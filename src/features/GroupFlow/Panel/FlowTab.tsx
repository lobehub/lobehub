import { diffFlowConfig, isSameFlowConfig } from '@lobechat/builtin-tool-group-management';
import type { ConversationContext, GroupFlowStep } from '@lobechat/types';
import { Button, Empty, Flexbox, Icon, Segmented, Switch, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ListIcon, PlayIcon, PlusIcon, WorkflowIcon } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

import { FlowAvatars } from '../FlowAvatar';
import StepStatusIcon from '../StepStatusIcon';
import { useGroupPanelStore } from '../store';
import { type FlowRuns, useLatestFlowUpdate } from '../useFlowRuns';
import { useFlowTalk } from '../useFlowTalk';
import { flowPeople, useFlowText } from '../useFlowText';
import FlowCanvas from './FlowCanvas';

const EMPTY_STEPS: GroupFlowStep[] = [];

const styles = stylex.create({
  card: {
    cursor: 'pointer',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: '10px',
    backgroundColor: cssVar.colorBgContainer,
  },
  link: {
    width: '1px',
    height: '12px',
    marginInlineStart: '22px',
    backgroundColor: cssVar.colorBorderSecondary,
  },
  marked: { borderColor: { 'default': cssVar.colorInfoBorder, ':hover': cssVar.colorInfo } },
  option: {
    paddingBlockStart: '12px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  toolbar: { flex: 'none', paddingBlock: '12px', paddingInline: '16px' },
});

export type FlowMark = 'added' | 'changed';

/** Steps the last edit in this topic touched, as long as it is still what the flow says. */
export const useFlowMarks = (context: ConversationContext): Map<string, FlowMark> => {
  const update = useLatestFlowUpdate(context);
  const config = useAgentGroupStore(
    (s) => agentGroupByIdSelectors.groupById(context.groupId ?? '')(s)?.config,
  );
  return useMemo(() => {
    const marks = new Map<string, FlowMark>();
    if (!update || !update.before.flow?.steps?.length) return marks;
    if (!isSameFlowConfig({ flow: config?.flow, limits: config?.limits }, update.after))
      return marks;
    for (const change of diffFlowConfig(update.before, update.after))
      if (change.kind === 'added' || change.kind === 'changed')
        marks.set(change.step.id, change.kind);
    return marks;
  }, [config?.flow, config?.limits, update]);
};

interface FlowTabProps {
  canEdit: boolean;
  context: ConversationContext;
  flowRuns: FlowRuns;
}

const FlowTab = memo<FlowTabProps>(({ canEdit, context, flowRuns }) => {
  const { t } = useTranslation('agentGroup');
  const groupId = context.groupId ?? '';
  const flow = useAgentGroupStore(
    (s) => agentGroupByIdSelectors.groupById(groupId)(s)?.config?.flow,
  );
  const updateGroupFlow = useAgentGroupStore((s) => s.updateGroupFlow);
  const flowView = useGroupPanelStore((s) => s.flowView);
  const setFlowView = useGroupPanelStore((s) => s.setFlowView);
  const openStep = useGroupPanelStore((s) => s.openStep);
  const { say } = useFlowTalk(context);
  const { summary } = useFlowText(groupId);
  const marks = useFlowMarks(context);
  const steps = flow?.steps ?? EMPTY_STEPS;
  const run = flowRuns.latest;
  const live = run && run.status !== 'completed' && run.status !== 'stopped' ? run : undefined;
  const statusOf = (step: GroupFlowStep) =>
    live?.steps.find((item) => item.step.id === step.id)?.status;

  const addStep = async () => {
    let number = steps.length + 1;
    while (steps.some((step) => step.id === `step-${number}`)) number += 1;
    const id = `step-${number}`;
    await updateGroupFlow(groupId, {
      flow: {
        ...flow,
        steps: [...steps, { id, title: t('flow.step.untitled'), type: 'leader' }],
      },
    });
    openStep(id);
  };

  if (steps.length === 0)
    return (
      <Empty
        description={t('flow.empty.desc')}
        icon={WorkflowIcon}
        style={{ padding: 24 }}
        title={t('flow.empty.title')}
        action={
          canEdit && (
            <Button icon={PlusIcon} variant={'secondary'} onClick={() => void addStep()}>
              {t('flow.step.add')}
            </Button>
          )
        }
      />
    );

  return (
    <Flexbox flex={1}>
      <Flexbox horizontal align={'center'} gap={8} {...stylex.props(styles.toolbar)}>
        <Segmented
          size={'small'}
          value={flowView}
          options={[
            { icon: <Icon icon={ListIcon} />, label: t('flow.view.list'), value: 'list' },
            { icon: <Icon icon={WorkflowIcon} />, label: t('flow.view.canvas'), value: 'canvas' },
          ]}
          onChange={setFlowView}
        />
        <Flexbox flex={1} />
        <Text fontSize={12} type={'secondary'}>
          {t('flow.total', { count: steps.length })}
        </Text>
      </Flexbox>
      {flowView === 'canvas' ? (
        <FlowCanvas context={context} marks={marks} statusOf={statusOf} steps={steps} />
      ) : (
        <Flexbox paddingInline={16}>
          {steps.map((step, index) => {
            const mark = marks.get(step.id);
            return (
              <Flexbox key={step.id}>
                {index > 0 && <div {...stylex.props(styles.link)} />}
                <Flexbox
                  data-testid={'flow-panel-step'}
                  gap={2}
                  paddingBlock={10}
                  paddingInline={12}
                  onClick={() => openStep(step.id)}
                  {...stylex.props(styles.card, !!mark && styles.marked)}
                >
                  <Flexbox horizontal align={'center'} gap={8}>
                    <StepStatusIcon number={index + 1} status={statusOf(step)} />
                    <Text ellipsis weight={500}>
                      {step.title}
                    </Text>
                    {(step.agentIds?.length ?? 0) > 1 && (
                      <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
                        {t('flow.step.parallel')}
                      </Text>
                    )}
                    {mark && (
                      <Text fontSize={12} style={{ flex: 'none' }} type={'info'}>
                        {t(`flow.mark.${mark}`)}
                      </Text>
                    )}
                    <Flexbox flex={1} />
                    <FlowAvatars
                      agentIds={flowPeople(step, context.agentId)}
                      groupId={groupId}
                      size={20}
                    />
                  </Flexbox>
                  <Text
                    ellipsis
                    fontSize={12}
                    style={{ paddingInlineStart: 28 }}
                    type={'secondary'}
                  >
                    {summary(step, steps)}
                  </Text>
                </Flexbox>
              </Flexbox>
            );
          })}
        </Flexbox>
      )}
      <Flexbox gap={12} padding={16}>
        <Flexbox horizontal align={'center'} gap={8}>
          <Button
            disabled={live?.status === 'running'}
            icon={PlayIcon}
            size={'small'}
            variant={'secondary'}
            onClick={() => void say(t('flow.say.tryRun'))}
          >
            {t('flow.change.tryRun')}
          </Button>
          {canEdit && (
            <Button icon={PlusIcon} size={'small'} variant={'ghost'} onClick={() => void addStep()}>
              {t('flow.step.add')}
            </Button>
          )}
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.option)}>
          <Flexbox flex={1} gap={2}>
            <Text>{t('flow.stepByStep.title')}</Text>
            <Text fontSize={12} type={'secondary'}>
              {flow?.stepByStep ? t('flow.stepByStep.on') : t('flow.stepByStep.off')}
            </Text>
          </Flexbox>
          <Switch
            aria-label={t('flow.stepByStep.title')}
            checked={!!flow?.stepByStep}
            disabled={!canEdit}
            size={'small'}
            onChange={(stepByStep) =>
              void updateGroupFlow(groupId, { flow: { ...flow!, stepByStep } })
            }
          />
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
});

FlowTab.displayName = 'GroupPanelFlow';

export default FlowTab;
