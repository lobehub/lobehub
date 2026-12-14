'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { memo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { AgentCredentialList } from '@/features/ProfileEditor/AgentCredentialList';
import AgentUserTools from '@/features/ProfileEditor/AgentUserTools';
import { useItemDetailStore } from '@/features/ProfileEditor/itemDetailStore';

/**
 * The Tools page: the tools and connectors the agent can act with, as one plain list. A row
 * opens its details in the page's right-hand panel.
 */
const ToolsEditor = memo(() => {
  const { t } = useTranslation('setting');
  const open = useItemDetailStore((s) => s.open);

  // Leaving the page takes its panel with it.
  useEffect(() => useItemDetailStore.getState().close, []);

  return (
    // ProfileArea's WideScreenContainer owns the centered column and wide-screen preference.
    <Flexbox gap={24} paddingBlock={'8px 48px'}>
      <Flexbox gap={4}>
        <Text fontSize={24} weight={600}>
          {t('settingAgent.toolsPage.title')}
        </Text>
        <Text type={'secondary'}>{t('settingAgent.toolsPage.desc')}</Text>
      </Flexbox>

      <AgentCredentialList />
      <AgentUserTools
        filterAvailableInWeb
        useAllMetaList
        kind={'tools'}
        variant={'list'}
        onOpenDetail={open}
      />
    </Flexbox>
  );
});

ToolsEditor.displayName = 'ToolsEditor';

export default ToolsEditor;
