'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';

import type { InviteAgentParams, InviteAgentState } from '../../../types';

export const InviteAgentInspector = memo<
  BuiltinInspectorProps<InviteAgentParams, InviteAgentState>
>(({ isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const displayName = pluginState?.agentName;
  const avatar = pluginState?.agentAvatar;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={displayName}
      title={t('builtins.builtin-group-agent-builder.apiName.inviteAgent')}
      subjectIcon={
        avatar && (
          <Avatar avatar={avatar} shape={'square'} size={16} title={displayName || undefined} />
        )
      }
    />
  );
});

InviteAgentInspector.displayName = 'InviteAgentInspector';

export default InviteAgentInspector;
