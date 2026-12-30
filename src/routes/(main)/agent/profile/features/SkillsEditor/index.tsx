'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { memo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import AgentUserTools from '@/features/ProfileEditor/AgentUserTools';
import { useItemDetailStore } from '@/features/ProfileEditor/itemDetailStore';
import { SkillScopeSwitch, useSkillScope } from '@/features/SkillsList';
import { useAgentStore } from '@/store/agent';

import AgentOwnSkills from './AgentOwnSkills';

/**
 * The Skills page: the agent's own skills and the library skills turned on for it, switched
 * between All / This agent / Others. A library row opens its details in the page's right-hand
 * panel; an own skill opens its detail modal (or its document).
 */
const SkillsEditor = memo(() => {
  const { t } = useTranslation('setting');
  const open = useItemDetailStore((s) => s.open);
  const agentId = useAgentStore((s) => s.activeAgentId);
  const [scope, setScope] = useSkillScope('profile');

  // Leaving the page takes its panel with it.
  useEffect(() => useItemDetailStore.getState().close, []);

  return (
    <Flexbox gap={24} paddingBlock={'8px 48px'}>
      <Flexbox gap={4}>
        <Text fontSize={24} weight={600}>
          {t('settingAgent.skillsPage.title')}
        </Text>
        <Text type={'secondary'}>{t('settingAgent.skillsPage.desc')}</Text>
      </Flexbox>

      <Flexbox horizontal>
        <SkillScopeSwitch value={scope} onChange={setScope} />
      </Flexbox>

      {scope !== 'other' && agentId && (
        <AgentOwnSkills agentId={agentId} hideWhenEmpty={scope === 'all'} />
      )}

      {scope !== 'agent' && (
        <AgentUserTools
          filterAvailableInWeb
          useAllMetaList
          kind={'skills'}
          variant={'list'}
          onOpenDetail={open}
        />
      )}
    </Flexbox>
  );
});

SkillsEditor.displayName = 'SkillsEditor';

export default SkillsEditor;
