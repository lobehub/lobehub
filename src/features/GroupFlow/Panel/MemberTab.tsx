import type { ConversationContext } from '@lobechat/types';
import { Button, Flexbox, Markdown, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { PencilIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveAgentRuntimeLabel } from '@/features/AgentProfileCard/runtime';
import ModelSelect from '@/features/ModelSelect';
import { useQueryRoute } from '@/hooks/useQueryRoute';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/selectors';

import Clamp from '../Clamp';
import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import StepStatusIcon from '../StepStatusIcon';
import { useGroupPanelStore } from '../store';
import { flowPeople, useFlowText } from '../useFlowText';
import Section from './Section';

const styles = stylex.create({
  step: {
    cursor: 'pointer',
    minHeight: '32px',
    marginInline: '-6px',
    paddingInline: '6px',
    borderRadius: '6px',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
  },
});

interface MemberTabProps {
  agentId: string;
  canEdit: boolean;
  context: ConversationContext;
}

/** One of the group's people: what they are for, what they run on, which steps are theirs. */
const MemberTab = memo<MemberTabProps>(({ agentId, canEdit, context }) => {
  const { t } = useTranslation(['agentGroup', 'chat']);
  const groupId = context.groupId ?? '';
  const group = useAgentGroupStore(agentGroupByIdSelectors.groupById(groupId));
  const updateMemberAgentConfig = useAgentGroupStore((s) => s.updateMemberAgentConfig);
  const listEntry = useHomeStore(homeAgentListSelectors.getAgentById(agentId));
  const openStep = useGroupPanelStore((s) => s.openStep);
  const router = useQueryRoute();
  const getName = useFlowPersonName(groupId);
  const { summary } = useFlowText(groupId);
  const [saving, setSaving] = useState(false);

  const agent = group?.agents.find((item) => item.id === agentId);
  if (!agent) return null;

  const isLeader = agentId === group!.supervisorAgentId;
  const steps = group!.config?.flow?.steps ?? [];
  const own = steps.flatMap((step, index) =>
    flowPeople(step, group!.supervisorAgentId ?? '').includes(agentId) ? [{ index, step }] : [],
  );
  const runtime = resolveAgentRuntimeLabel({ listEntry });
  const prompt = agent.systemRole?.trim();

  const changeModel = async ({ model, provider }: { model: string; provider: string }) => {
    setSaving(true);
    try {
      await updateMemberAgentConfig(groupId, agentId, { model, provider });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox data-testid={'group-member'} gap={20} padding={16}>
      <Flexbox horizontal align={'center'} gap={12}>
        <FlowAvatar agentId={agentId} groupId={groupId} size={40} />
        <Flexbox flex={1} style={{ minWidth: 0 }}>
          <Text ellipsis fontSize={15} weight={500}>
            {getName(agentId)}
          </Text>
          <Text ellipsis fontSize={12} type={'secondary'}>
            {(!(isLeader && agent.virtual) && agent.description) ||
              (isLeader ? t('leader.role') : '')}
          </Text>
        </Flexbox>
        {canEdit && (
          <Button
            icon={PencilIcon}
            size={'small'}
            variant={'secondary'}
            onClick={() => router.push(`/group/${groupId}/profile`, { query: { tab: agentId } })}
          >
            {t('profile.edit')}
          </Button>
        )}
      </Flexbox>

      <Section title={t('groupSidebar.agentProfile.model', { ns: 'chat' })}>
        {runtime ? (
          <Text>{runtime}</Text>
        ) : canEdit && agent.model ? (
          <ModelSelect
            loading={saving}
            value={{ model: agent.model, provider: agent.provider ?? undefined }}
            onChange={changeModel}
          />
        ) : (
          <Text>{agent.model}</Text>
        )}
      </Section>

      <Section title={t('member.steps')}>
        {own.length === 0 && <Text type={'secondary'}>{t('member.noSteps')}</Text>}
        {own.map(({ index, step }) => (
          <Flexbox
            horizontal
            align={'center'}
            gap={8}
            key={step.id}
            onClick={() => openStep(step.id)}
            {...stylex.props(styles.step)}
          >
            <StepStatusIcon number={index + 1} />
            <Text ellipsis style={{ flex: 'none', maxWidth: '50%' }}>
              {step.title}
            </Text>
            <Text ellipsis fontSize={12} type={'secondary'}>
              {summary(step, steps)}
            </Text>
          </Flexbox>
        ))}
      </Section>

      <Section title={t('member.prompt')}>
        {prompt ? (
          <Clamp maxHeight={220}>
            <Markdown fontSize={13} variant={'chat'}>
              {prompt}
            </Markdown>
          </Clamp>
        ) : (
          <Text type={'secondary'}>{t('profile.promptEmpty')}</Text>
        )}
      </Section>

      {!agent.virtual && (
        <Text fontSize={12} type={'secondary'}>
          {t('member.shared')}
        </Text>
      )}
    </Flexbox>
  );
});

MemberTab.displayName = 'GroupPanelMember';

export default MemberTab;
