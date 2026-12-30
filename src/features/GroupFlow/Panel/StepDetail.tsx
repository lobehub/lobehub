import type { ConversationContext, GroupFlowStep } from '@lobechat/types';
import { Button, Flexbox, Tag, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { PencilIcon, PlayIcon, RotateCwIcon, Trash2Icon } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import { useGroupPanelStore } from '../store';
import type { FlowRuns } from '../useFlowRuns';
import { useFlowTalk } from '../useFlowTalk';
import { useFlowText } from '../useFlowText';
import { flowPeople, useFlowMarks } from './FlowTab';
import Section from './Section';
import StepEditor from './StepEditor';

const styles = stylex.create({
  marked: {
    padding: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorInfoBorder,
    borderRadius: '8px',
  },
  text: { lineHeight: 1.6, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' },
});

interface StepDetailProps {
  canEdit: boolean;
  context: ConversationContext;
  flowRuns: FlowRuns;
  index: number;
  step: GroupFlowStep;
  steps: GroupFlowStep[];
}

const StepDetail = memo<StepDetailProps>(({ canEdit, context, flowRuns, index, step, steps }) => {
  const { t } = useTranslation('agentGroup');
  const groupId = context.groupId ?? '';
  const [editing, setEditing] = useState(false);
  const getName = useFlowPersonName(groupId);
  const group = useAgentGroupStore(agentGroupByIdSelectors.groupById(groupId));
  const updateGroupFlow = useAgentGroupStore((s) => s.updateGroupFlow);
  const back = useGroupPanelStore((s) => s.back);
  const { clearReference, refer, say } = useFlowTalk(context);
  const { onFail } = useFlowText(groupId);
  const mark = useFlowMarks(context).get(step.id);

  // While a step is open, what is typed is about it.
  const { id, title } = step;
  useEffect(() => {
    refer({ id, title, type: 'leader' }, index + 1);
  }, [id, index, refer, title]);
  useEffect(() => clearReference, [clearReference]);

  const run = flowRuns.latest;
  const isRunning = run?.status === 'running';
  const ran = run?.steps.some((item) => item.step.id === step.id && item.executions.length > 0);
  const readable = step.inputs
    ? steps.flatMap((item, position) =>
        step.inputs!.includes(item.id) ? [{ item, position }] : [],
      )
    : steps.slice(0, index).map((item, position) => ({ item, position }));

  const save = (next: GroupFlowStep[]) =>
    updateGroupFlow(groupId, { flow: { ...group?.config?.flow, steps: next } });

  const remove = async () => {
    try {
      await save(
        steps
          .filter((item) => item.id !== step.id)
          .map((item) => {
            const { inputs, onFail: route, ...rest } = item;
            return {
              ...rest,
              ...(inputs && { inputs: inputs.filter((input) => input !== step.id) }),
              ...(route && route.backTo !== step.id && { onFail: route }),
            };
          }),
      );
      back();
    } catch {
      toast.error(t('flow.edit.failed'));
    }
  };

  if (editing)
    return (
      <StepEditor
        groupId={groupId}
        index={index}
        step={step}
        steps={steps}
        onDone={() => setEditing(false)}
        onSave={(next) => save(steps.map((item) => (item.id === step.id ? next : item)))}
      />
    );

  return (
    <Flexbox data-testid={'flow-step-detail'} gap={16} padding={16}>
      {mark && (
        <Flexbox horizontal>
          <Tag color={'blue'}>{t(`flow.mark.${mark}`)}</Tag>
        </Flexbox>
      )}
      <Section title={t('flow.step.who')}>
        {flowPeople(step, context.agentId).map((agentId) => (
          <Flexbox horizontal align={'center'} gap={8} key={agentId}>
            <FlowAvatar agentId={agentId} groupId={groupId} size={24} />
            <Text ellipsis weight={500}>
              {getName(agentId)}
            </Text>
            <Text ellipsis fontSize={12} type={'secondary'}>
              {group?.agents.find((agent) => agent.id === agentId && !agent.virtual)?.description}
            </Text>
          </Flexbox>
        ))}
        {step.type === 'agents' && !step.agentIds?.length && (
          <Text type={'danger'}>{t('flow.step.nobody')}</Text>
        )}
      </Section>
      <Section title={t('flow.step.what')}>
        <Text {...stylex.props(styles.text)} type={step.instruction ? undefined : 'secondary'}>
          {step.instruction ||
            (step.type === 'confirm' ? t('flow.step.confirmHint') : t('flow.step.whatDefault'))}
        </Text>
      </Section>
      {step.type === 'agents' && index > 0 && (
        <Section title={t('flow.step.reads')}>
          <Flexbox horizontal gap={6} wrap={'wrap'}>
            {readable.length === 0 && (
              <Text type={'secondary'}>{t('flow.step.readsOnlyTask')}</Text>
            )}
            {readable.map(({ item, position }) => (
              <Tag key={item.id}>
                {t('flow.step.named', { number: position + 1, title: item.title })}
              </Tag>
            ))}
          </Flexbox>
        </Section>
      )}
      {step.passCriteria && (
        <>
          <Section title={t('flow.step.passes')}>
            <div {...stylex.props(styles.text, mark === 'changed' && styles.marked)}>
              {step.passCriteria}
            </div>
          </Section>
          <Section title={t('flow.step.fails')}>
            <Text {...stylex.props(styles.text)}>{onFail(step, steps)}</Text>
          </Section>
        </>
      )}
      <Flexbox horizontal gap={8} wrap={'wrap'}>
        {canEdit && (
          <Button icon={PencilIcon} variant={'secondary'} onClick={() => setEditing(true)}>
            {t('flow.edit.manually')}
          </Button>
        )}
        {step.type === 'agents' && (
          <Button
            disabled={isRunning}
            icon={PlayIcon}
            variant={'secondary'}
            onClick={() =>
              void say(t('flow.say.tryStep', { number: index + 1, title: step.title }))
            }
          >
            {t('flow.change.tryStep')}
          </Button>
        )}
        {ran && step.type !== 'confirm' && (
          <Button
            disabled={isRunning}
            icon={RotateCwIcon}
            variant={'secondary'}
            onClick={() =>
              void say(t('flow.say.rerunFrom', { number: index + 1, title: step.title }))
            }
          >
            {t('flow.action.rerunFrom')}
          </Button>
        )}
        {canEdit && (
          <Button danger icon={Trash2Icon} variant={'ghost'} onClick={() => void remove()}>
            {t('flow.edit.remove')}
          </Button>
        )}
      </Flexbox>
      <Text fontSize={12} type={'secondary'}>
        {t('flow.step.sayHint')}
      </Text>
    </Flexbox>
  );
});

StepDetail.displayName = 'FlowStepDetail';

export default StepDetail;
