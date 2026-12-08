'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentDevicePoolBinding, {
  ManageDevicePoolsButton,
} from '@/features/AgentDevicePool/AgentDevicePoolBinding';
import { useAgentStore } from '@/store/agent';

/**
 * The devices this agent may operate: every device it has access to by default,
 * or only the devices of one device pool. Anything about which devices an agent
 * may reach — a pool today, per-agent grants later — belongs on this page.
 */
const DevicesEditor = memo(() => {
  const { t } = useTranslation('setting');
  const agentId = useAgentStore((s) => s.activeAgentId || '');

  return (
    <Flexbox gap={32} paddingBlock={'8px 48px'}>
      <Flexbox horizontal align={'flex-start'} gap={16} justify={'space-between'}>
        <Flexbox gap={4}>
          <Text fontSize={24} weight={600}>
            {t('devicePools.agent.page.title')}
          </Text>
          <Text type={'secondary'}>{t('devicePools.agent.page.desc')}</Text>
        </Flexbox>
        <ManageDevicePoolsButton />
      </Flexbox>
      <AgentDevicePoolBinding agentId={agentId} />
    </Flexbox>
  );
});

DevicesEditor.displayName = 'DevicesEditor';

export default DevicesEditor;
