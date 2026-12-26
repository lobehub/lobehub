'use client';

import { AGENT_CHAT_URL } from '@lobechat/const';
import { agentDisplayName, type DeviceFixedAgentBindingItem } from '@lobechat/types';
import {
  Button,
  createModal,
  Flexbox,
  ModalFooter,
  type ModalInstance,
  Text,
  toast,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import PrivateLockIcon from '@/components/PrivateLockIcon';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

const styles = stylex.create({
  body: {
    paddingBlockStart: '12px',
    paddingBlockEnd: '24px',
    paddingInline: 16,
  },
  list: {
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    maxHeight: 280,
    overflowY: 'auto',
    padding: 4,
  },
  meta: {
    flex: '1',
    minWidth: 0,
  },
  name: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  row: {
    borderRadius: cssVar.borderRadius,
    paddingBlock: 6,
    paddingInline: 8,
  },
  rowLink: {
    backgroundColor: {
      ':hover': cssVar.colorFillTertiary,
      'default': 'transparent',
    },
    cursor: 'pointer',
  },
});

export interface FixedAgentBindings {
  agents: DeviceFixedAgentBindingItem[];
  /** Fixed agents the caller can't see (a teammate's private agent): counted, never named. */
  hiddenCount: number;
}

export interface FixedAgentsBlockModalProps {
  bindings: FixedAgentBindings;
  /** Label of the continue button, e.g. "Remove device". */
  continueText: string;
  /**
   * Reads the bindings again from the server. The list shown after an unbind
   * always comes from here, never from the local guess of what changed — the
   * server may refuse (or silently drop) a policy write.
   */
  fetchBindings: () => Promise<FixedAgentBindings>;
  /** Continue the blocked action (opens its usual confirm) once nothing pins the device. */
  onContinue: () => void;
  title: ReactNode;
  /** Switch one agent back to member choice; rejects when the write fails. */
  unbind: (agentId: string) => Promise<void>;
}

const isPinned = (bindings: FixedAgentBindings) =>
  bindings.agents.length + bindings.hiddenCount > 0;

export const FixedAgentsBlockBody = memo<Omit<FixedAgentsBlockModalProps, 'title'>>(
  ({ bindings: initial, continueText, fetchBindings, onContinue, unbind }) => {
    const { t } = useTranslation(['setting', 'chat', 'common']);
    const { close } = useModalContext();
    const navigate = useWorkspaceAwareNavigate();
    const currentUserId = useUserStore(userProfileSelectors.userId);

    const [bindings, setBindings] = useState(initial);
    // `'all'` while the footer's "unbind all" runs, otherwise the ids in flight.
    const [pending, setPending] = useState<Set<string> | 'all'>(() => new Set());

    const unbindable = bindings.agents.filter((agent) => agent.canUnbind);
    const isBusy = pending === 'all' || pending.size > 0;

    const runUnbind = async (agentIds: string[]) => {
      let failed = 0;
      for (const agentId of agentIds) {
        try {
          await unbind(agentId);
        } catch {
          failed += 1;
        }
      }

      let next: FixedAgentBindings | undefined;
      try {
        next = await fetchBindings();
        setBindings(next);
      } catch {
        // Keep the current list; the failure toast below still fires.
      }

      const latest = next;
      const stillPinned = latest
        ? agentIds.filter((id) => latest.agents.some((agent) => agent.id === id)).length
        : agentIds.length;
      if (failed > 0 || stillPinned > 0) {
        toast.error(t('devices.fixedAgents.unbindFailed', { ns: 'setting' }));
      }
    };

    const unbindOne = async (agentId: string) => {
      setPending((prev) => new Set(prev === 'all' ? [] : prev).add(agentId));
      try {
        await runUnbind([agentId]);
      } finally {
        setPending((prev) => {
          if (prev === 'all') return prev;
          const next = new Set(prev);
          next.delete(agentId);
          return next;
        });
      }
    };

    const unbindAll = async () => {
      setPending('all');
      try {
        await runUnbind(unbindable.map((agent) => agent.id));
      } finally {
        setPending(new Set());
      }
    };

    const openAgent = (agentId: string) => {
      close();
      navigate(AGENT_CHAT_URL(agentId));
    };

    const creatorLabel = (agent: DeviceFixedAgentBindingItem) =>
      agent.creator.userId === currentUserId
        ? t('devices.fixedAgents.createdByYou', { ns: 'setting' })
        : t('devices.fixedAgents.createdBy', {
            name:
              agent.creator.fullName ||
              agent.creator.username ||
              t('workspaceSetting.devices.unknownEnroller', { ns: 'setting' }),
            ns: 'setting',
          });

    if (!isPinned(bindings)) {
      return (
        <>
          <Flexbox gap={12} {...stylex.props(styles.body)}>
            <Text>{t('devices.fixedAgents.cleared', { ns: 'setting' })}</Text>
          </Flexbox>
          <ModalFooter>
            <Button onClick={close}>{t('cancel', { ns: 'common' })}</Button>
            <Button
              danger
              type={'primary'}
              onClick={() => {
                close();
                onContinue();
              }}
            >
              {continueText}
            </Button>
          </ModalFooter>
        </>
      );
    }

    return (
      <>
        <Flexbox gap={12} {...stylex.props(styles.body)}>
          <Text>
            {t(
              unbindable.length > 0 ? 'devices.fixedAgents.unbindDesc' : 'devices.fixedAgents.desc',
              { ns: 'setting' },
            )}
          </Text>
          <Flexbox {...stylex.props(styles.list)}>
            {bindings.agents.map((agent) => {
              const displayName = agentDisplayName(agent, t('untitledAgent', { ns: 'chat' }));
              const rowPending = pending === 'all' ? agent.canUnbind : pending.has(agent.id);
              return (
                <Flexbox
                  horizontal
                  align={'center'}
                  gap={8}
                  key={agent.id}
                  role={'link'}
                  tabIndex={0}
                  title={t('devices.fixedAgents.open', { ns: 'setting' })}
                  {...stylex.props(styles.row, styles.rowLink)}
                  onClick={() => openAgent(agent.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && event.target === event.currentTarget) {
                      event.preventDefault();
                      openAgent(agent.id);
                    }
                  }}
                >
                  <AgentAvatar
                    agentId={agent.id}
                    avatar={agent.avatar ?? undefined}
                    background={agent.backgroundColor ?? undefined}
                    name={displayName}
                    size={28}
                  />
                  <Flexbox gap={2} {...stylex.props(styles.meta)}>
                    <Flexbox horizontal align={'center'} gap={4}>
                      <span {...stylex.props(styles.name)}>{displayName}</span>
                      {agent.visibility === 'private' && <PrivateLockIcon />}
                    </Flexbox>
                    <Text ellipsis fontSize={12} type={'secondary'}>
                      {creatorLabel(agent)}
                    </Text>
                  </Flexbox>
                  {agent.canUnbind && (
                    <Button
                      disabled={isBusy && !rowPending}
                      loading={rowPending}
                      size={'small'}
                      onClick={(event) => {
                        event.stopPropagation();
                        void unbindOne(agent.id);
                      }}
                    >
                      {t('devices.fixedAgents.unbind', { ns: 'setting' })}
                    </Button>
                  )}
                </Flexbox>
              );
            })}
            {bindings.hiddenCount > 0 && (
              <Text type={'secondary'} {...stylex.props(styles.row)}>
                {t('devices.fixedAgents.hidden', { count: bindings.hiddenCount, ns: 'setting' })}
              </Text>
            )}
          </Flexbox>
        </Flexbox>
        <ModalFooter>
          {unbindable.length > 1 && (
            <Button
              disabled={isBusy && pending !== 'all'}
              loading={pending === 'all'}
              onClick={() => void unbindAll()}
            >
              {t('devices.fixedAgents.unbindAll', { count: unbindable.length, ns: 'setting' })}
            </Button>
          )}
          <Button type={'primary'} onClick={close}>
            {t('gotIt', { ns: 'common' })}
          </Button>
        </ModalFooter>
      </>
    );
  },
);

FixedAgentsBlockBody.displayName = 'FixedAgentsBlockBody';

/**
 * Shown instead of the remove / make-private confirm when workspace agents pin
 * the device as their fixed run device: the server would refuse the change, so
 * name the agents (and who created each), let the caller switch the ones they
 * may edit back to member choice, and continue to the usual confirm once
 * nothing pins the device any more.
 */
export const openFixedAgentsBlockModal = ({
  title,
  ...props
}: FixedAgentsBlockModalProps): ModalInstance =>
  createModal({
    content: <FixedAgentsBlockBody {...props} />,
    styles: { content: { padding: 0 } },
    title,
    width: 460,
  });
