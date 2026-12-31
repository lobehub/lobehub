import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { ConversationContext, GroupRunLimits } from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Icon, Markdown, Select, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import {
  ArrowRightLeftIcon,
  ChevronRightIcon,
  PencilIcon,
  PlusIcon,
  UserMinusIcon,
} from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AddGroupMemberModal from '@/features/AddAgentMemberModal';
import AgentGroupAvatar from '@/features/AgentGroupAvatar';
import { useQueryRoute } from '@/hooks/useQueryRoute';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

import Clamp from '../Clamp';
import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import { memberTab, useGroupPanelStore } from '../store';
import { DEFAULT_COMPRESSION_THRESHOLD, useFlowText } from '../useFlowText';
import LeaderPicker from './LeaderPicker';

const styles = stylex.create({
  box: {
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '10px',
  },
  clickable: {
    cursor: 'pointer',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
  },
  divided: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  grid: {
    display: 'grid',
    gap: '12px',
    gridTemplateColumns: '1fr 1fr',
    padding: '12px',
  },
  link: {
    cursor: 'pointer',
    minHeight: '40px',
    paddingInline: '4px',
    borderRadius: '8px',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
  },
  row: { minHeight: '40px', paddingInline: '12px' },
});

const UNLIMITED = 'none';
const LIMIT_OPTIONS: Record<keyof GroupRunLimits, (number | undefined)[]> = {
  compressionThreshold: [0.4, DEFAULT_COMPRESSION_THRESHOLD, 0.6, 0.7, 0.8, 0.9],
  maxCost: [undefined, 0.5, 1, 2, 5, 10, 20],
  maxDuration: [undefined, 10, 30, 60, 120],
};

const Block = memo<{ action?: ReactNode; children: ReactNode; title: ReactNode }>(
  ({ action, children, title }) => (
    <Flexbox gap={8}>
      <Flexbox horizontal align={'center'} height={28} justify={'space-between'}>
        <Text weight={500}>{title}</Text>
        {action}
      </Flexbox>
      {children}
    </Flexbox>
  ),
);
Block.displayName = 'GroupProfileBlock';

/** Who is in the group, who leads it, what a run may use, and the way to its flow. */
const ProfileTab = memo<{ canEdit: boolean; context: ConversationContext }>(
  ({ canEdit, context }) => {
    const { t } = useTranslation('agentGroup');
    const groupId = context.groupId ?? '';
    const group = useAgentGroupStore(agentGroupByIdSelectors.groupById(groupId));
    const meta = useAgentGroupStore(agentGroupByIdSelectors.groupMeta(groupId), isEqual);
    const members = useAgentGroupStore(agentGroupByIdSelectors.groupMembers(groupId), isEqual);
    const memberAvatars = useAgentGroupStore(
      agentGroupByIdSelectors.groupMemberAvatars(groupId),
      isEqual,
    );
    const updateGroupFlow = useAgentGroupStore((s) => s.updateGroupFlow);
    const addAgentsToGroup = useAgentGroupStore((s) => s.addAgentsToGroup);
    const removeAgentFromGroup = useAgentGroupStore((s) => s.removeAgentFromGroup);
    const openTab = useGroupPanelStore((s) => s.openTab);
    const openStep = useGroupPanelStore((s) => s.openStep);
    const router = useQueryRoute();
    const getName = useFlowPersonName(groupId);
    const { limit } = useFlowText(groupId);
    const [adding, setAdding] = useState(false);

    if (!group) return null;

    const leader = group.agents.find((agent) => agent.id === group.supervisorAgentId);
    const limits = group.config?.limits ?? {};
    const steps = group.config?.flow?.steps ?? [];
    const sendsBack = steps.filter((step) => step.onFail);
    const maxRetries = Math.max(0, ...sendsBack.map((step) => step.onFail!.maxRetries));

    const edit = () => router.push(`/group/${groupId}/profile`);

    const setLimit = async (field: keyof GroupRunLimits, value?: number) => {
      const next: GroupRunLimits = { ...limits, [field]: value };
      if (value === undefined) delete next[field];
      try {
        await updateGroupFlow(groupId, { limits: next });
      } catch {
        toast.error(t('flow.edit.failed'));
      }
    };

    const remove = async (agentId: string) => {
      try {
        await removeAgentFromGroup(groupId, agentId);
      } catch {
        toast.error(t('flow.edit.failed'));
      }
    };

    return (
      <Flexbox data-testid={'group-profile'} gap={20} padding={16}>
        <Flexbox horizontal align={'center'} gap={12}>
          <AgentGroupAvatar
            avatar={meta.avatar}
            backgroundColor={meta.backgroundColor}
            memberAvatars={memberAvatars}
            size={40}
          />
          <Flexbox flex={1} style={{ minWidth: 0 }}>
            <Text ellipsis fontSize={15} weight={500}>
              {meta.title}
            </Text>
            <Text ellipsis fontSize={12} type={'secondary'}>
              {meta.description}
            </Text>
          </Flexbox>
          {canEdit && (
            <Button icon={PencilIcon} size={'small'} variant={'secondary'} onClick={edit}>
              {t('profile.edit')}
            </Button>
          )}
        </Flexbox>

        {(group.content?.trim() || canEdit) && (
          <Block title={t('profile.prompt')}>
            {group.content?.trim() ? (
              <Clamp maxHeight={132}>
                <Markdown fontSize={13} variant={'chat'}>
                  {group.content}
                </Markdown>
              </Clamp>
            ) : (
              <Text type={'secondary'}>{t('profile.promptEmpty')}</Text>
            )}
          </Block>
        )}

        <Block title={t('leader.title')}>
          <Flexbox
            horizontal
            align={'center'}
            gap={10}
            padding={12}
            onClick={() => openTab(memberTab(group.supervisorAgentId ?? ''))}
            {...stylex.props(styles.box, styles.clickable)}
          >
            <FlowAvatar agentId={group.supervisorAgentId ?? ''} groupId={groupId} size={32} />
            <Flexbox flex={1} style={{ minWidth: 0 }}>
              <Text ellipsis weight={500}>
                {getName(group.supervisorAgentId ?? '')}
              </Text>
              <Text ellipsis fontSize={12} type={'secondary'}>
                {(!leader?.virtual && leader?.description) || t('leader.role')}
              </Text>
            </Flexbox>
            {canEdit && (
              <LeaderPicker
                agents={group.agents}
                groupId={groupId}
                leaderId={group.supervisorAgentId}
              >
                <Button
                  icon={ArrowRightLeftIcon}
                  size={'small'}
                  variant={'secondary'}
                  onClick={(event) => event.stopPropagation()}
                >
                  {t('leader.change')}
                </Button>
              </LeaderPicker>
            )}
          </Flexbox>
        </Block>

        <Block
          title={t('settings.members', { count: members.length })}
          action={
            canEdit && (
              <Button
                icon={PlusIcon}
                size={'small'}
                variant={'ghost'}
                onClick={() => setAdding(true)}
              >
                {t('settings.addMember')}
              </Button>
            )
          }
        >
          {members.length > 0 && (
            <Flexbox {...stylex.props(styles.box)}>
              {members.map((member, index) => (
                <Flexbox
                  horizontal
                  align={'center'}
                  gap={10}
                  key={member.id}
                  onClick={() => openTab(memberTab(member.id))}
                  {...stylex.props(styles.row, styles.clickable, index > 0 && styles.divided)}
                >
                  <FlowAvatar agentId={member.id} groupId={groupId} size={24} />
                  <Text ellipsis style={{ flex: 'none', maxWidth: '45%' }}>
                    {getName(member.id)}
                  </Text>
                  <Text ellipsis fontSize={12} style={{ flex: 1 }} type={'secondary'}>
                    {member.description}
                  </Text>
                  {canEdit && (
                    <ActionIcon
                      danger
                      icon={UserMinusIcon}
                      size={'small'}
                      title={t('settings.removeMember')}
                      onClick={(event) => {
                        event.stopPropagation();
                        void remove(member.id);
                      }}
                    />
                  )}
                </Flexbox>
              ))}
            </Flexbox>
          )}
        </Block>

        <Block title={t('limits.title')}>
          <div {...stylex.props(styles.box, styles.grid)}>
            {(['maxCost', 'maxDuration', 'compressionThreshold'] as const).map((field) => {
              const fallback =
                field === 'compressionThreshold' ? DEFAULT_COMPRESSION_THRESHOLD : undefined;
              const value = limits[field] ?? fallback;
              const options = [...new Set([...LIMIT_OPTIONS[field], value])].toSorted(
                (a, b) => (a ?? -1) - (b ?? -1),
              );
              return (
                <Flexbox gap={4} key={field}>
                  <Text fontSize={12} type={'secondary'}>
                    {t(`limits.${field}`)}
                  </Text>
                  <Select
                    aria-label={t(`limits.${field}`)}
                    disabled={!canEdit}
                    size={'small'}
                    value={value === undefined ? UNLIMITED : String(value)}
                    options={options.map((option) => ({
                      label: limit(field, option),
                      value: option === undefined ? UNLIMITED : String(option),
                    }))}
                    onChange={(next) =>
                      void setLimit(field, next === UNLIMITED ? undefined : Number(next))
                    }
                  />
                </Flexbox>
              );
            })}
            <Flexbox gap={4}>
              <Text fontSize={12} type={'secondary'}>
                {t('limits.redo')}
              </Text>
              {sendsBack.length > 0 ? (
                <Button
                  size={'small'}
                  style={{ alignSelf: 'flex-start' }}
                  variant={'text'}
                  onClick={() => openStep(sendsBack[0].id)}
                >
                  {t('flow.step.backTimes', { count: maxRetries })}
                </Button>
              ) : (
                <Text type={'secondary'}>{t('limits.redoUnset')}</Text>
              )}
            </Flexbox>
          </div>
          <Text fontSize={12} type={'secondary'}>
            {t('limits.hint')}
          </Text>
        </Block>

        <Flexbox
          horizontal
          align={'center'}
          justify={'space-between'}
          onClick={() => openTab('flow')}
          {...stylex.props(styles.link)}
        >
          <Text weight={500}>{t('flow.title')}</Text>
          <Flexbox horizontal align={'center'} gap={4}>
            <Text fontSize={12} type={'secondary'}>
              {steps.length > 0 ? t('flow.total', { count: steps.length }) : t('flow.unset')}
            </Text>
            <Icon color={cssVar.colorTextTertiary} icon={ChevronRightIcon} size={ICON_SIZE.sm} />
          </Flexbox>
        </Flexbox>

        <AddGroupMemberModal
          existingMembers={group.agents.map((agent) => agent.id)}
          groupId={groupId}
          open={adding}
          onCancel={() => setAdding(false)}
          onConfirm={async (agentIds) => {
            if (agentIds.length > 0) await addAgentsToGroup(groupId, agentIds);
            setAdding(false);
          }}
        />
      </Flexbox>
    );
  },
);

ProfileTab.displayName = 'GroupPanelProfile';

export default ProfileTab;
