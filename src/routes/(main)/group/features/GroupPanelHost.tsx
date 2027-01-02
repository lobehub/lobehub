'use client';

import { memo } from 'react';

import GroupPanel from '@/features/GroupFlow/Panel';
import { useResourceAccess } from '@/features/ResourcePermission/useResourceAccess';
import { usePermission } from '@/hooks/usePermission';

import { useGroupContext } from './Conversation/useGroupContext';

const GroupPanelHost = memo<{ mobile?: boolean }>(({ mobile }) => {
  const context = useGroupContext();
  const { allowed } = usePermission('edit_own_content');
  const { canEditResource } = useResourceAccess('agentGroup', context.groupId);

  return <GroupPanel canEdit={allowed && canEditResource} context={context} mobile={mobile} />;
});

GroupPanelHost.displayName = 'GroupPanelHost';

export default GroupPanelHost;
