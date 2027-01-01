'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import { AgentMigrationBadge, useAgentTransferJob } from '@/features/AgentTransferMigration';
import { useAgentContext } from '@/features/Conversation/useAgentContext';
import NavHeader from '@/features/NavHeader';
import OpenInAppButton from '@/features/OpenInAppButton';
import TopicCommentButton from '@/features/TopicComment/TopicCommentButton';
import TopicEngineSwitcher from '@/features/TopicEngine';
import { useEffectiveWorkingDirectory } from '@/hooks/useEffectiveWorkingDirectory';
import { useAgentStore } from '@/store/agent';
import { chatConfigByIdSelectors } from '@/store/agent/selectors';
import { useElectronStore } from '@/store/electron';
import { sidebarRow } from '@/styles/density.stylex';

import AgentAvatarLink from './AgentAvatarLink';
import HeaderActions from './HeaderActions';
import ShareButton from './ShareButton';
import Tags from './Tags';
import TerminalPanelToggle from './TerminalPanelToggle';
import WorkingPanelToggle from './WorkingPanelToggle';

// Below this column width the header is a solid in-flow bar with a bottom
// border; at or above it, the header floats above the full-bleed message
// stream (Codex-style): the 960px reading column stays clear of the floating
// slots, which keep their own opaque backing for when content scrolls under.
const FLOATING_HEADER_QUERY = '@container agent-chat-layout (min-width: 1200px)';

const Q = FLOATING_HEADER_QUERY;

const headerStyles = stylex.create({
  container: {
    position: { default: 'relative', [Q]: 'absolute' },
    containerName: 'agent-conv-header',
    containerType: 'inline-size',
    borderBlockEndWidth: { default: '1px', [Q]: 'medium' },
    borderBlockEndStyle: { default: 'solid', [Q]: 'none' },
    borderBlockEndColor: { default: cssVar.colorBorderSecondary, [Q]: 'currentcolor' },
    backgroundColor: { default: cssVar.colorBgContainer, [Q]: 'transparent' },
    backgroundImage: 'none',
    pointerEvents: { default: null, [Q]: 'none' },
    zIndex: { default: null, [Q]: 10 },
    insetBlockStart: { default: null, [Q]: 0 },
    insetInline: { default: null, [Q]: 0 },
  },
  leftContent: {
    overflow: 'hidden',
    flexGrow: { default: 1, [Q]: 0 },
    flexShrink: 1,
    flexBasis: 'auto',
    minWidth: 0,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    /* Keep the menu button clear of the rounded corners that clip it */
    paddingInlineEnd: { default: null, [Q]: '4px' },
    borderRadius: { default: null, [Q]: cssVar.borderRadius },
  },
  rightContent: {
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    borderRadius: { default: null, [Q]: cssVar.borderRadius },
  },
  slotLeft: {
    overflow: { default: 'hidden', [Q]: 'visible' },
    /* Hug the title pill so the transparent middle stays click-through;
       kept narrow so the floating pill covers less of the stream below */
    flexGrow: { default: 1, [Q]: 0 },
    flexShrink: 1,
    flexBasis: 'auto',
    minWidth: 0,
    pointerEvents: { default: null, [Q]: 'auto' },
    maxWidth: { default: null, [Q]: '220px' },
  },
  // Migration chip, narrow/solid mode: in-flow at the head of the right-hand
  // action group, so it reads as a status alongside the actions and can never
  // collide with the (uncapped) title. Hidden once the header switches to
  // floating mode (the centered overlay takes over).
  migrationChipInline: {
    flexShrink: 0,
    display: { default: null, [Q]: 'none' },
  },
  // Migration chip, wide/floating mode: centered against the whole header row
  // (not the leftover space between slots, which skews with title width). The
  // wrapper is click-through; the chip re-enables its own pointer events.
  // Collisions can't happen here — the floating title pill is capped narrow.
  migrationChipOverlay: {
    pointerEvents: 'none',
    position: 'absolute',
    zIndex: 11,
    insetBlockStart: 0,
    insetInline: 0,
    display: { default: 'none', [Q]: 'flex' },
    alignItems: 'center',
    justifyContent: 'center',
    height: sidebarRow.headerHeight,
  },
  slotRight: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
    minWidth: 0,
    pointerEvents: { default: null, [Q]: 'auto' },
  },
});

interface HeaderProps {
  /**
   * Lead with the agent's avatar, linked to its page. Split view always does; a standalone topic
   * (`/topic/:id`) does too, since no agent sidebar says whose conversation it is.
   */
  showAgentAvatar?: boolean;
}

const Header = memo<HeaderProps>(({ showAgentAvatar }) => {
  const { agentId, topicId } = useAgentContext();
  // No home/desktop fallback: the IDE button should only show up once the user
  // explicitly picked a working directory (topic / agent / device default).
  const workingDirectory = useEffectiveWorkingDirectory(agentId || undefined, {
    homeFallback: false,
    topicId,
  });
  const splitView = useElectronStore((s) => s.splitView);
  const isLocalSystemEnabled = useAgentStore((s) =>
    agentId ? chatConfigByIdSelectors.isLocalSystemEnabledById(agentId)(s) : false,
  );

  // History-backfill chip in the center slot; the hook shares one SWR key with
  // the rest of the migration UI, so this adds no extra polling.
  const { data: transferJob } = useAgentTransferJob({ agentId });

  const withAvatar = splitView || !!showAgentAvatar;

  return (
    <div {...stylex.props(headerStyles.container)}>
      <NavHeader
        left={
          <Flexbox
            allowShrink
            horizontal
            align={'center'}
            className={stylex.props(headerStyles.leftContent).className}
            gap={4}
          >
            {withAvatar && agentId && <AgentAvatarLink agentId={agentId} />}
            <Tags />
            <HeaderActions />
          </Flexbox>
        }
        right={
          <Flexbox
            horizontal
            align={'center'}
            className={stylex.props(headerStyles.rightContent).className}
            gap={4}
          >
            {transferJob && agentId && (
              <div {...stylex.props(headerStyles.migrationChipInline)}>
                <AgentMigrationBadge agentId={agentId} />
              </div>
            )}
            <TopicEngineSwitcher agentId={agentId} topicId={topicId} />
            {isLocalSystemEnabled && workingDirectory && (
              <OpenInAppButton workingDirectory={workingDirectory} />
            )}
            <TerminalPanelToggle />
            <TopicCommentButton />
            <ShareButton />
            <WorkingPanelToggle />
          </Flexbox>
        }
        slotClassNames={{
          left: stylex.props(headerStyles.slotLeft).className,
          right: stylex.props(headerStyles.slotRight).className,
        }}
      />
      {transferJob && agentId && (
        <div {...stylex.props(headerStyles.migrationChipOverlay)}>
          <AgentMigrationBadge agentId={agentId} />
        </div>
      )}
    </div>
  );
});

export default Header;
