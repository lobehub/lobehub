'use client';

import type { EditTitleArgs } from '@lobechat/editor-runtime';
import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { EditTitleState } from '../../../types';

export const EditTitleInspector = memo<BuiltinInspectorProps<EditTitleArgs, EditTitleState>>(
  ({ args, partialArgs, isArgumentsStreaming }) => {
    const { t } = useTranslation('plugin');

    const title = args?.title || partialArgs?.title;

    return (
      <InspectorRow
        active={isArgumentsStreaming}
        subject={title}
        title={t('builtins.builtin-page-agent.apiName.editTitle')}
      />
    );
  },
);

EditTitleInspector.displayName = 'EditTitleInspector';

export default EditTitleInspector;
