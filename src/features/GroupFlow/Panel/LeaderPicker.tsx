import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { AgentGroupMember } from '@lobechat/types';
import { agentDisplayName } from '@lobechat/types';
import { Center, Flexbox, Icon, Popover, SearchBar, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, SparklesIcon } from 'lucide-react';
import { memo, type ReactElement, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { useAddableGroupMembers } from '@/features/AddAgentMemberModal/useAddableGroupMembers';
import { useClientDataSWR } from '@/libs/swr';
import { chatGroupService } from '@/services/chatGroup';
import { useAgentGroupStore } from '@/store/agentGroup';

const styles = stylex.create({
  foot: {
    paddingBlock: '8px',
    paddingInline: '12px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  list: { overflowY: 'auto', maxHeight: '280px', paddingInline: '6px' },
  option: {
    cursor: 'pointer',
    width: '100%',
    minHeight: '44px',
    paddingBlock: '4px',
    paddingInline: '8px',
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: '8px',
    font: 'inherit',
    color: 'inherit',
    textAlign: 'start',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
  },
  picked: { backgroundColor: cssVar.colorFillTertiary },
  system: {
    flex: 'none',
    width: '28px',
    height: '28px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '50%',
    color: cssVar.colorTextSecondary,
  },
});

interface OptionProps {
  avatar: ReactNode;
  busy: boolean;
  desc?: string;
  onPick: () => void;
  picked: boolean;
  title: string;
}

const Option = memo<OptionProps>(({ avatar, busy, desc, onPick, picked, title }) => (
  <button
    aria-pressed={picked}
    disabled={busy}
    type={'button'}
    onClick={onPick}
    {...stylex.props(styles.option, picked && styles.picked)}
  >
    <Flexbox horizontal align={'center'} gap={10}>
      {avatar}
      <Flexbox flex={1} style={{ minWidth: 0 }}>
        <Text ellipsis weight={500}>
          {title}
        </Text>
        {desc && (
          <Text ellipsis fontSize={12} type={'secondary'}>
            {desc}
          </Text>
        )}
      </Flexbox>
      {picked && <Icon icon={CheckIcon} size={ICON_SIZE.md} />}
    </Flexbox>
  </button>
));

Option.displayName = 'LeaderOption';

interface LeaderPickerProps {
  agents: AgentGroupMember[];
  children: ReactElement;
  groupId: string;
  leaderId?: string;
}

const LeaderPickerContent = memo<Omit<LeaderPickerProps, 'children'> & { onDone: () => void }>(
  ({ agents, groupId, leaderId, onDone }) => {
    const { t } = useTranslation(['agentGroup', 'common']);
    const [search, setSearch] = useState('');
    const [busy, setBusy] = useState(false);
    const setGroupLeader = useAgentGroupStore((s) => s.setGroupLeader);
    // Only agents that live on their own can lead; the group's own ones exist only here.
    const { availableAgents } = useAddableGroupMembers([]);
    const { data: led } = useClientDataSWR('agentGroup/ledGroups', () =>
      chatGroupService.countLedGroups(),
    );
    const leader = agents.find((agent) => agent.id === leaderId);
    const isSystem = !leader || !!leader.virtual;

    const pick = async (agentId: string | null) => {
      if (agentId === null ? isSystem : agentId === leaderId) return onDone();
      setBusy(true);
      try {
        await setGroupLeader(groupId, agentId);
        onDone();
      } catch {
        toast.error(t('leader.failed'));
      } finally {
        setBusy(false);
      }
    };

    const keyword = search.trim().toLowerCase();
    const fallbackName = t('defaultSession', { ns: 'common' });
    const rank = (id: string) =>
      id === leaderId ? 0 : agents.some((agent) => agent.id === id) ? 1 : 2;
    const options = availableAgents
      .filter((agent) => agentDisplayName(agent, fallbackName).toLowerCase().includes(keyword))
      .toSorted((a, b) => rank(a.id) - rank(b.id));

    return (
      <Flexbox data-testid={'leader-picker'} gap={6} width={320}>
        <Flexbox padding={8} style={{ paddingBlockEnd: 0 }}>
          <SearchBar
            autoFocus
            placeholder={t('leader.search')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </Flexbox>
        <Flexbox gap={2} {...stylex.props(styles.list)}>
          {options.length > 0 && (
            <Text fontSize={12} style={{ padding: '4px 8px' }} type={'secondary'}>
              {t('leader.yours')}
            </Text>
          )}
          {options.map((agent) => {
            const count = led?.[agent.id] ?? 0;
            const isMember = agents.some((item) => item.id === agent.id && !item.isSupervisor);
            return (
              <Option
                busy={busy}
                key={agent.id}
                picked={agent.id === leaderId}
                title={agentDisplayName(agent, fallbackName)}
                avatar={
                  <AgentAvatar
                    agentId={agent.id}
                    avatar={agent.avatar}
                    background={agent.backgroundColor ?? undefined}
                    name={agentDisplayName(agent, fallbackName)}
                    shape={'circle'}
                    size={28}
                  />
                }
                desc={
                  isMember
                    ? t('leader.isMember')
                    : count > 0
                      ? t('leader.leads', { count })
                      : (agent.description ?? undefined)
                }
                onPick={() => void pick(agent.id)}
              />
            );
          })}
          {options.length === 0 && (
            <Text style={{ padding: '12px 8px' }} type={'secondary'}>
              {t(keyword ? 'leader.noMatch' : 'leader.noAgents')}
            </Text>
          )}
        </Flexbox>
        <div style={{ paddingInline: 6 }}>
          <Option
            busy={busy}
            desc={t('leader.system.desc')}
            picked={isSystem}
            title={t('leader.system.title')}
            avatar={
              <Center {...stylex.props(styles.system)}>
                <Icon icon={SparklesIcon} size={ICON_SIZE.sm} />
              </Center>
            }
            onPick={() => void pick(null)}
          />
        </div>
        <Text fontSize={12} type={'secondary'} {...stylex.props(styles.foot)}>
          {t('leader.note')}
        </Text>
      </Flexbox>
    );
  },
);

LeaderPickerContent.displayName = 'LeaderPickerContent';

/** Choose who leads the group. */
const LeaderPicker = memo<LeaderPickerProps>(({ children, ...rest }) => {
  const [open, setOpen] = useState(false);

  return (
    <Popover
      content={<LeaderPickerContent {...rest} onDone={() => setOpen(false)} />}
      open={open}
      placement={'bottomRight'}
      styles={{ content: { padding: 0 } }}
      trigger={'click'}
      onOpenChange={setOpen}
    >
      {children}
    </Popover>
  );
});

LeaderPicker.displayName = 'LeaderPicker';

export default LeaderPicker;
