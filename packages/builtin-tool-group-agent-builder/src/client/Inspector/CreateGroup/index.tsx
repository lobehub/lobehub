'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { Avatar } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CreateGroupParams, CreateGroupState } from '../../../types';

export const CreateGroupInspector = memo<
  BuiltinInspectorProps<CreateGroupParams, CreateGroupState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const title = args?.title || partialArgs?.title;
  const avatar = args?.avatar || partialArgs?.avatar;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={title}
      title={t('builtins.builtin-group-agent-builder.apiName.createGroup')}
      subjectIcon={
        avatar && <Avatar avatar={avatar} shape={'square'} size={16} title={title || undefined} />
      }
    />
  );
});

CreateGroupInspector.displayName = 'CreateGroupInspector';

export default CreateGroupInspector;
