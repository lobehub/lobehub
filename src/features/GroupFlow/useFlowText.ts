import type { FlowChange, FlowStepField } from '@lobechat/builtin-tool-group-management';
import type { GroupFlowStep, GroupRunLimits } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import { FLOW_USER_ID, useFlowPersonName } from './FlowAvatar';
import { formatSpend } from './format';
import { toOneLine } from './textDiff';

/** Where a conversation is compressed when the group does not say. */
export const DEFAULT_COMPRESSION_THRESHOLD = 0.5;

export const flowPeople = (step: GroupFlowStep, leaderId: string): string[] =>
  step.type === 'confirm'
    ? [FLOW_USER_ID]
    : step.type === 'leader'
      ? [leaderId]
      : (step.agentIds ?? []);

export interface FlowChangeLine {
  after?: string;
  /** Who does the step, or does it now. */
  agentIds?: string[];
  before?: string;
  /** Who did it before. */
  beforeAgentIds?: string[];
  /** Which part of the step changed. */
  field?: string;
  /** Written by people, of any length. */
  isProse?: boolean;
  key: string;
  label: string;
  /** The names behind `agentIds`, for a line that is a whole step. */
  names?: string;
  /** What a new step's result has to meet. */
  passCriteria?: string;
  /** The step it is about, opened when the line is clicked. */
  stepId?: string;
  /** Its place in the flow. */
  stepNumber?: number;
  text?: string;
}

/** A step and its changes in the words of the product, shared by the card and the panel. */
export const useFlowText = (groupId?: string, leaderId = '') => {
  const { t } = useTranslation('agentGroup');
  const getName = useFlowPersonName(groupId);

  const people = (step: GroupFlowStep): string => {
    if (step.type === 'confirm') return t('flow.people.you');
    if (step.type === 'leader') return t('leader.title');
    return (step.agentIds ?? []).map(getName).join(t('flow.people.separator'));
  };

  const onFail = (step: GroupFlowStep, steps: GroupFlowStep[]): string => {
    if (!step.passCriteria) return '';
    const back = steps.findIndex((item) => item.id === step.onFail?.backTo);
    return back < 0
      ? t('flow.step.askWhenFailed')
      : t('flow.step.backToTimes', { count: step.onFail!.maxRetries, number: back + 1 });
  };

  const inputs = (step: GroupFlowStep, steps: GroupFlowStep[]): string => {
    const readable = step.inputs
      ? steps.filter((item) => step.inputs!.includes(item.id))
      : steps.slice(
          0,
          steps.findIndex((item) => item.id === step.id),
        );
    return readable.map((item) => item.title).join(t('flow.people.separator'));
  };

  const limit = (field: keyof GroupRunLimits, value?: number): string => {
    if (field === 'compressionThreshold')
      return t('limits.compressAt', {
        percent: Math.round((value ?? DEFAULT_COMPRESSION_THRESHOLD) * 100),
      });
    if (value === undefined) return t('limits.none');
    if (field === 'maxCost') return formatSpend(value) ?? t('limits.none');
    return t('limits.minutes', { count: value });
  };

  const field = (step: GroupFlowStep, name: FlowStepField, steps: GroupFlowStep[]): string => {
    switch (name) {
      case 'agentIds':
      case 'type': {
        return people(step);
      }
      case 'inputs': {
        return inputs(step, steps);
      }
      case 'onFail': {
        return onFail(step, steps);
      }
      default: {
        return step[name] ?? '';
      }
    }
  };

  const fieldName = (name: FlowStepField): string => {
    switch (name) {
      case 'agentIds':
      case 'type': {
        return t('flow.step.who');
      }
      case 'inputs': {
        return t('flow.step.reads');
      }
      case 'instruction': {
        return t('flow.step.what');
      }
      case 'onFail': {
        return t('flow.step.fails');
      }
      case 'passCriteria': {
        return t('flow.step.passes');
      }
      case 'title': {
        return t('flow.step.name');
      }
    }
  };

  /** One line under a step's title: what matters most about it. */
  const summary = (step: GroupFlowStep, steps: GroupFlowStep[]): string => {
    if (step.type === 'confirm')
      return toOneLine(step.instruction || '') || t('flow.step.confirmHint');
    const back = step.onFail ? onFail(step, steps) : '';
    return back || toOneLine(step.instruction || step.passCriteria || '');
  };

  const describeChange = (
    change: FlowChange,
    steps: { after: GroupFlowStep[]; before: GroupFlowStep[] },
  ): FlowChangeLine[] => {
    switch (change.kind) {
      case 'added': {
        return [
          {
            agentIds: flowPeople(change.step, leaderId),
            key: `added-${change.step.id}`,
            label: change.step.title,
            names: people(change.step),
            passCriteria: change.step.passCriteria,
            stepId: change.step.id,
            stepNumber: change.index + 1,
            text: summary(change.step, steps.after),
          },
        ];
      }
      case 'changed': {
        // Going from a member to the user changes both; one line says it.
        const fields = change.fields.filter(
          (name) => name !== 'type' || !change.fields.includes('agentIds'),
        );
        return fields.map((name) => ({
          after: field(change.step, name, steps.after) || t('flow.change.cleared'),
          before: field(change.before, name, steps.before) || undefined,
          field: fieldName(name),
          ...((name === 'agentIds' || name === 'type') && {
            agentIds: flowPeople(change.step, leaderId),
            beforeAgentIds: flowPeople(change.before, leaderId),
          }),
          isProse: name === 'instruction' || name === 'passCriteria',
          key: `changed-${change.step.id}-${name}`,
          label: change.step.title,
          stepId: change.step.id,
          stepNumber: change.index + 1,
        }));
      }
      case 'limit': {
        return [
          {
            after: limit(change.field, change.after),
            before: limit(change.field, change.before),
            key: `limit-${change.field}`,
            label: t(`limits.${change.field}`),
          },
        ];
      }
      case 'moved': {
        return [
          {
            key: 'moved',
            label: t('flow.change.order'),
            text: steps.after.map((step) => step.title).join(' → '),
          },
        ];
      }
      case 'removed': {
        return [
          {
            before: change.step.title,
            key: `removed-${change.step.id}`,
            label: t('flow.change.removed'),
          },
        ];
      }
      case 'stepByStep': {
        return [
          {
            key: 'stepByStep',
            label: t('flow.stepByStep.title'),
            text: change.value ? t('flow.stepByStep.on') : t('flow.stepByStep.off'),
          },
        ];
      }
    }
  };

  return { describeChange, inputs, limit, onFail, people, summary };
};
