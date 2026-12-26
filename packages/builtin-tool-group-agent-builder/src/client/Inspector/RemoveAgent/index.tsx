'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';

import type { RemoveAgentParams, RemoveAgentState } from '../../../types';

export const RemoveAgentInspector = memo<
  BuiltinInspectorProps<RemoveAgentParams, RemoveAgentState>
>(({ isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const displayName = pluginState?.agentName;
  const avatar = pluginState?.agentAvatar;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={displayName}
      title={t('builtins.builtin-group-agent-builder.apiName.removeAgent')}
      subjectIcon={
        avatar && (
          <Avatar avatar={avatar} shape={'square'} size={16} title={displayName || undefined} />
        )
      }
    />
  );
});

RemoveAgentInspector.displayName = 'RemoveAgentInspector';

export default RemoveAgentInspector;
