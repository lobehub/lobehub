import {
  DEFAULT_GROUP_FLOW_MAX_RETRIES,
  type GroupFlowStep,
  type GroupFlowStepType,
} from '@lobechat/types';
import {
  Button,
  Flexbox,
  Input,
  InputNumber,
  Segmented,
  Select,
  Text,
  TextArea,
  toast,
} from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import Section from './Section';

interface StepEditorProps {
  groupId: string;
  index: number;
  onDone: () => void;
  onSave: (step: GroupFlowStep) => Promise<void>;
  step: GroupFlowStep;
  steps: GroupFlowStep[];
}

const ASK = 'ask';

/** Change a step by hand, for those who would rather not say it. */
const StepEditor = memo<StepEditorProps>(({ groupId, index, onDone, onSave, step, steps }) => {
  const { t } = useTranslation('agentGroup');
  const members = useAgentGroupStore(agentGroupByIdSelectors.groupMembers(groupId), isEqual);
  const getName = useFlowPersonName(groupId);
  const [draft, setDraft] = useState(step);
  const [saving, setSaving] = useState(false);
  const patch = (value: Partial<GroupFlowStep>) => setDraft((old) => ({ ...old, ...value }));

  const isAgents = draft.type === 'agents';
  const isValid = !!draft.title.trim() && (!isAgents || !!draft.agentIds?.length);

  const save = async () => {
    setSaving(true);
    const { agentIds, id, inputs, instruction, onFail, passCriteria, title, type } = draft;
    const criteria = isAgents ? passCriteria?.trim() : undefined;
    try {
      await onSave({
        id,
        title: title.trim(),
        type,
        ...(isAgents && { agentIds }),
        ...(isAgents && inputs && { inputs }),
        ...(instruction?.trim() && { instruction: instruction.trim() }),
        ...(criteria && { passCriteria: criteria }),
        ...(criteria && onFail && { onFail }),
      });
      onDone();
    } catch {
      toast.error(t('flow.edit.failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox data-testid={'flow-step-editor'} gap={16} padding={16}>
      <Section title={t('flow.edit.title')}>
        <Input
          aria-label={t('flow.edit.title')}
          value={draft.title}
          onChange={(event) => patch({ title: event.target.value })}
        />
      </Section>
      <Section title={t('flow.step.who')}>
        <Segmented<GroupFlowStepType>
          block
          size={'small'}
          value={draft.type}
          options={[
            { label: t('flow.edit.type.agents'), value: 'agents' },
            { label: t('flow.edit.type.leader'), value: 'leader' },
            { label: t('flow.edit.type.confirm'), value: 'confirm' },
          ]}
          onChange={(type) => patch({ type })}
        />
        {isAgents && (
          <Select
            aria-label={t('flow.step.who')}
            mode={'multiple'}
            placeholder={t('flow.edit.pickMembers')}
            value={draft.agentIds ?? []}
            options={members.map((member) => ({
              label: (
                <Flexbox horizontal align={'center'} gap={6}>
                  <FlowAvatar agentId={member.id} groupId={groupId} size={18} />
                  {getName(member.id)}
                </Flexbox>
              ),
              title: getName(member.id),
              value: member.id,
            }))}
            onChange={(agentIds) => patch({ agentIds: agentIds as string[] })}
          />
        )}
      </Section>
      <Section title={draft.type === 'confirm' ? t('flow.edit.confirmWhat') : t('flow.step.what')}>
        <TextArea
          aria-label={t('flow.step.what')}
          autoSize={{ maxRows: 14, minRows: 3 }}
          value={draft.instruction ?? ''}
          onChange={(event) => patch({ instruction: event.target.value })}
        />
      </Section>
      {isAgents && index > 0 && (
        <>
          <Section title={t('flow.step.passes')}>
            <TextArea
              aria-label={t('flow.step.passes')}
              autoSize={{ maxRows: 14, minRows: 2 }}
              placeholder={t('flow.edit.passesPlaceholder')}
              value={draft.passCriteria ?? ''}
              onChange={(event) => patch({ passCriteria: event.target.value })}
            />
          </Section>
          {!!draft.passCriteria?.trim() && (
            <Section title={t('flow.step.fails')}>
              <Flexbox horizontal align={'center'} gap={8}>
                <Select
                  aria-label={t('flow.step.fails')}
                  style={{ flex: 1 }}
                  value={draft.onFail?.backTo ?? ASK}
                  options={[
                    { label: t('flow.step.askWhenFailed'), value: ASK },
                    ...steps.slice(0, index).map((item, position) => ({
                      label: t('flow.edit.backTo', { number: position + 1, title: item.title }),
                      value: item.id,
                    })),
                  ]}
                  onChange={(value) =>
                    patch({
                      onFail:
                        value === ASK
                          ? undefined
                          : {
                              backTo: value as string,
                              maxRetries:
                                draft.onFail?.maxRetries ?? DEFAULT_GROUP_FLOW_MAX_RETRIES,
                            },
                    })
                  }
                />
                {draft.onFail && (
                  <>
                    <InputNumber
                      aria-label={t('flow.edit.maxRetries')}
                      max={10}
                      min={0}
                      style={{ width: 72 }}
                      value={draft.onFail.maxRetries}
                      onChange={(maxRetries) =>
                        patch({
                          onFail: { backTo: draft.onFail!.backTo, maxRetries: maxRetries ?? 0 },
                        })
                      }
                    />
                    <Text fontSize={12} type={'secondary'}>
                      {t('flow.edit.times')}
                    </Text>
                  </>
                )}
              </Flexbox>
            </Section>
          )}
        </>
      )}
      <Flexbox horizontal gap={8}>
        <Button
          disabled={!isValid}
          loading={saving}
          variant={'primary'}
          onClick={() => void save()}
        >
          {t('flow.edit.save')}
        </Button>
        <Button variant={'ghost'} onClick={onDone}>
          {t('flow.edit.cancel')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

StepEditor.displayName = 'FlowStepEditor';

export default StepEditor;
