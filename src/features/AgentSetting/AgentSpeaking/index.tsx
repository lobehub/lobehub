'use client';

import { Form, useForm } from '@lobehub/ui/form';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

import { useStore } from '../store';
import SpeakingStyle from './SpeakingStyle';
import WorkingStatusText from './WorkingStatusText';

/** How the agent sounds: the way it talks, and what it says while a reply is on its way. */
const AgentSpeaking = memo(() => {
  const { t } = useTranslation('setting');
  const form = useForm();
  const agentId = useStore((s) => s.id);
  // It travels with the instruction, so an agent that runs on its own prompt alone never reads it.
  const speakingStyleSupported = useAgentStore(
    agentByIdSelectors.isAgentSystemRoleAppliedById(agentId ?? ''),
  );

  return (
    <Form
      form={form}
      itemsType={'flat'}
      variant={'borderless'}
      items={[
        ...(speakingStyleSupported
          ? [
              {
                children: <SpeakingStyle />,
                desc: t('settingAgent.speakingStyle.hint'),
                label: t('settingAgent.speakingStyle.tone'),
                layout: 'vertical' as const,
              },
            ]
          : []),
        {
          children: <WorkingStatusText />,
          desc: t('settingOpening.workingStatusText.desc'),
          label: t('settingOpening.workingStatusText.title'),
          layout: 'vertical',
        },
      ]}
    />
  );
});

export default AgentSpeaking;
