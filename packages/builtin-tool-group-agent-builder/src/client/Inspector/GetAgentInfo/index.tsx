'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';

import type { GetAgentInfoParams } from '../../../types';

interface GetAgentInfoState {
  avatar?: string;
  title?: string;
}

export const GetAgentInfoInspector = memo<
  BuiltinInspectorProps<GetAgentInfoParams, GetAgentInfoState>
>(({ isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');
  const title = pluginState?.title;
  const avatar = pluginState?.avatar;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={title}
      title={t('builtins.builtin-group-agent-builder.apiName.getAgentInfo')}
      subjectIcon={
        avatar && <Avatar avatar={avatar} shape={'square'} size={16} title={title || undefined} />
      }
    />
  );
});

GetAgentInfoInspector.displayName = 'GetAgentInfoInspector';

export default GetAgentInfoInspector;
