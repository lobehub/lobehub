import { AGENT_CHAT_URL, DEFAULT_INBOX_TITLE } from '@lobechat/const';
import { agentDisplayName } from '@lobechat/types';
import { Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { useAgentAvatarActivity } from '@/features/AgentAvatarActivity/useAgentAvatarActivity';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useAgentStore } from '@/store/agent';
import { agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';

const styles = stylex.create({
  link: {
    display: 'inline-flex',
    flex: 'none',
    marginInlineStart: '8px',
    borderRadius: cssVar.borderRadiusSM,
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimaryBorder },
    outlineOffset: { 'default': null, ':focus-visible': '1px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
  },
});

interface AgentAvatarLinkProps {
  agentId: string;
  /** Where it leads; the home of the agent by default. */
  to?: string;
}

/** Whose conversation this is, and the way into that agent's own page. */
const AgentAvatarLink = memo<AgentAvatarLinkProps>(({ agentId, to = AGENT_CHAT_URL(agentId) }) => {
  const { t } = useTranslation(['topic', 'chat']);
  const agentMeta = useAgentStore((s) => agentSelectors.getAgentMetaById(agentId)(s));
  const isInbox = useAgentStore((s) => builtinAgentSelectors.inboxAgentId(s) === agentId);
  const { avatar, hover } = useAgentAvatarActivity(agentId);

  const name = agentDisplayName(
    agentMeta,
    isInbox ? DEFAULT_INBOX_TITLE : t('untitledAgent', { ns: 'chat' }),
  );
  const label = t('openAgent', { name });

  return (
    <Tooltip title={label}>
      <WorkspaceLink aria-label={label} to={to} {...hover} {...stylex.props(styles.link)}>
        <AgentAvatar
          {...avatar}
          agentId={agentId}
          alt={name}
          avatar={agentMeta.avatar}
          background={agentMeta.backgroundColor}
          name={name}
          shape={'square'}
          size={24}
        />
      </WorkspaceLink>
    </Tooltip>
  );
});

AgentAvatarLink.displayName = 'AgentAvatarLink';

export default AgentAvatarLink;
