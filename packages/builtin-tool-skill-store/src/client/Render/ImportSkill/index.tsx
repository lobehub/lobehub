'use client';

import {
  ToolResult,
  ToolResultList,
  ToolResultRow,
  ToolResultStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Tag } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ImportSkillParams, ImportSkillState } from '../../../types';

const STATUS_KEY = {
  created: 'builtins.builtin-skill-store.render.status.created',
  unchanged: 'builtins.builtin-skill-store.render.status.unchanged',
  updated: 'builtins.builtin-skill-store.render.status.updated',
} as const;

const ImportSkill = memo<BuiltinRenderProps<ImportSkillParams, ImportSkillState>>(
  ({ pluginState, content }) => {
    const { t } = useTranslation('plugin');
    const { description, name, status, success } = pluginState || {};
    if (success === undefined) return null;

    return (
      <ToolResult>
        {success ? (
          <ToolResultList>
            <ToolResultRow
              description={description}
              tags={status && <Tag>{t(STATUS_KEY[status])}</Tag>}
              title={name}
            />
          </ToolResultList>
        ) : (
          <ToolResultStatus
            title={t('builtins.builtin-skill-store.render.importFailed')}
            tone={'error'}
          >
            {content}
          </ToolResultStatus>
        )}
      </ToolResult>
    );
  },
);

ImportSkill.displayName = 'ImportSkill';

export default ImportSkill;
