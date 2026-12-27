'use client';

import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import AgentSpeaking from '@/features/AgentSetting/AgentSpeaking';
import AgentSettingsPage from '@/features/AgentSettingsPage';
import ResourceConfigAccessGate from '@/features/ResourcePermission/ResourceConfigAccessGate';

const AgentSpeakingPage = () => {
  const { t } = useTranslation('setting');
  const { aid } = useParams<{ aid: string }>();

  return (
    <ResourceConfigAccessGate
      redirectPath={`/agent/${aid ?? ''}`}
      resourceId={aid}
      resourceType="agent"
    >
      <AgentSettingsPage title={t('settingAgent.speakingStyle.label')}>
        <AgentSpeaking />
      </AgentSettingsPage>
    </ResourceConfigAccessGate>
  );
};

export default AgentSpeakingPage;
