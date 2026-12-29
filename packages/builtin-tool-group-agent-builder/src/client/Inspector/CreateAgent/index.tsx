'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';

import type { CreateAgentParams, CreateAgentState } from '../../../types';

export const CreateAgentInspector = memo<
  BuiltinInspectorProps<CreateAgentParams, CreateAgentState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const title = args?.title || partialArgs?.title;
  const avatar = args?.avatar || partialArgs?.avatar;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={title}
      title={t('builtins.builtin-group-agent-builder.apiName.createAgent')}
      subjectIcon={
        avatar && <Avatar avatar={avatar} shape={'square'} size={16} title={title || undefined} />
      }
    />
  );
});

CreateAgentInspector.displayName = 'CreateAgentInspector';

export default CreateAgentInspector;
