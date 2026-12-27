'use client';

import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import AgentCharacterCard from '@/features/AgentCharacterCard';
import AgentSettingsPage from '@/features/AgentSettingsPage';
import ResourceConfigAccessGate from '@/features/ResourcePermission/ResourceConfigAccessGate';

const AgentCharacterPage = () => {
  const { t } = useTranslation('setting');
  const { aid } = useParams<{ aid: string }>();

  return (
    <ResourceConfigAccessGate
      redirectPath={`/agent/${aid ?? ''}`}
      resourceId={aid}
      resourceType="agent"
    >
      <AgentSettingsPage bleed title={t('agentTab.character')}>
        <AgentCharacterCard />
      </AgentSettingsPage>
    </ResourceConfigAccessGate>
  );
};

export default AgentCharacterPage;
