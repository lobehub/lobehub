'use client';

import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';

import AgentLobePet from '@/features/AgentSetting/AgentLobePet';
import AgentSettingsPage from '@/features/AgentSettingsPage';
import ResourceConfigAccessGate from '@/features/ResourcePermission/ResourceConfigAccessGate';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

const AgentPetPage = () => {
  const { t } = useTranslation('setting');
  const { aid } = useParams<{ aid: string }>();
  const enableLobePet = useServerConfigStore(serverConfigSelectors.enableLobePet);
  const serverConfigInit = useServerConfigStore((s) => s.serverConfigInit);

  if (serverConfigInit && !enableLobePet) {
    return <Navigate replace to="../profile" />;
  }

  return (
    <ResourceConfigAccessGate
      redirectPath={`/agent/${aid ?? ''}`}
      resourceId={aid}
      resourceType="agent"
    >
      <AgentSettingsPage title={t('agentTab.lobePet')}>
        <AgentLobePet />
      </AgentSettingsPage>
    </ResourceConfigAccessGate>
  );
};

export default AgentPetPage;
