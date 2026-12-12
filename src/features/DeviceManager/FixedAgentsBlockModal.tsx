'use client';

import { agentDisplayName, type DeviceBoundAgentItem } from '@lobechat/types';
import {
  Button,
  createModal,
  Flexbox,
  ModalFooter,
  type ModalInstance,
  Text,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import PrivateLockIcon from '@/components/PrivateLockIcon';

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
    maxHeight: 240,
    overflowY: 'auto',
    padding: 4,
  },
  name: {
    flex: '1',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  row: {
    paddingBlock: 6,
    paddingInline: 8,
  },
});

export interface FixedAgentBindings {
  agents: DeviceBoundAgentItem[];
  /** Fixed agents the caller can't see (a teammate's private agent): counted, never named. */
  hiddenCount: number;
}

const FixedAgentsBlockBody = memo<{ bindings: FixedAgentBindings }>(({ bindings }) => {
  const { t } = useTranslation(['setting', 'chat', 'common']);
  const { close } = useModalContext();

  return (
    <>
      <Flexbox gap={12} {...stylex.props(styles.body)}>
        <Text>{t('devices.fixedAgents.desc', { ns: 'setting' })}</Text>
        <Flexbox {...stylex.props(styles.list)}>
          {bindings.agents.map((agent) => {
            const displayName = agentDisplayName(agent, t('untitledAgent', { ns: 'chat' }));
            return (
              <Flexbox
                horizontal
                align={'center'}
                gap={8}
                key={agent.id}
                {...stylex.props(styles.row)}
              >
                <AgentAvatar
                  agentId={agent.id}
                  avatar={agent.avatar ?? undefined}
                  background={agent.backgroundColor ?? undefined}
                  name={displayName}
                  size={24}
                />
                <span {...stylex.props(styles.name)}>{displayName}</span>
                {agent.visibility === 'private' && <PrivateLockIcon />}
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
        <Button type={'primary'} onClick={close}>
          {t('gotIt', { ns: 'common' })}
        </Button>
      </ModalFooter>
    </>
  );
});

FixedAgentsBlockBody.displayName = 'FixedAgentsBlockBody';

/**
 * Shown instead of the remove / make-private confirm when workspace agents pin
 * the device as their fixed run device: the server would refuse the change, so
 * name the agents to change first rather than offering a button that can only
 * fail.
 */
export const openFixedAgentsBlockModal = ({
  bindings,
  title,
}: {
  bindings: FixedAgentBindings;
  title: ReactNode;
}): ModalInstance =>
  createModal({
    content: <FixedAgentsBlockBody bindings={bindings} />,
    styles: { content: { padding: 0 } },
    title,
    width: 420,
  });
