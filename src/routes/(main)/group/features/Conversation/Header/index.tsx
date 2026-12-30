'use client';

import { cssVar, Flexbox } from '@lobehub/ui';
import { memo, Suspense } from 'react';

import { AgentMigrationBadge } from '@/features/AgentTransferMigration';
import { HeaderMembers, HeaderRunStatus } from '@/features/GroupFlow/HeaderRunStatus';
import { useGroupPanelStore } from '@/features/GroupFlow/store';
import NavHeader from '@/features/NavHeader';
import ToggleRightPanelButton from '@/features/RightPanel/ToggleRightPanelButton';
import WideScreenButton from '@/features/WideScreenContainer/WideScreenButton';
import { useAgentGroupStore } from '@/store/agentGroup';

import { useGroupContext } from '../useGroupContext';
import ShareButton from './ShareButton';

const Header = memo(() => {
  // Same source as `useGroupContext` — the resolved group, not the route-synced
  // chat-store global, which is transiently empty on navigation.
  const groupId = useAgentGroupStore((s) => s.activeGroupId);
  const context = useGroupContext();
  const open = useGroupPanelStore((s) => s.open);
  const toggle = useGroupPanelStore((s) => s.toggle);

  return (
    <NavHeader
      left={groupId && <HeaderRunStatus context={context} />}
      right={
        <Flexbox
          horizontal
          align={'center'}
          gap={8}
          style={{ backgroundColor: cssVar.colorBgContainer }}
        >
          {/* Progress chip for a heavy group transfer/copy still filling in its
              conversations; renders nothing once the backfill finishes. */}
          {groupId && <AgentMigrationBadge groupId={groupId} />}
          {groupId && <HeaderMembers groupId={groupId} />}
          <WideScreenButton />
          <Suspense>
            <ShareButton />
          </Suspense>
          {groupId && <ToggleRightPanelButton showActive expand={open} onToggle={toggle} />}
        </Flexbox>
      }
    />
  );
});

export default Header;
