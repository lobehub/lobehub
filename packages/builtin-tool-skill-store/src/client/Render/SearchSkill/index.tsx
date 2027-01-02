'use client';

import {
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Tag } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SearchSkillParams, SearchSkillState } from '../../../types';

const SearchSkill = memo<BuiltinRenderProps<SearchSkillParams, SearchSkillState>>(
  ({ pluginState }) => {
    const { t } = useTranslation('plugin');
    const items = pluginState?.items ?? [];

    return (
      <ToolResult>
        {items.length === 0 ? (
          <ToolResultEmpty>{t('builtins.builtin-skill-store.inspector.noResults')}</ToolResultEmpty>
        ) : (
          <ToolResultList>
            {items.map((skill) => (
              <ToolResultRow
                description={skill.summary || skill.description}
                descriptionRows={2}
                key={skill.identifier}
                tags={skill.category && <Tag>{skill.category}</Tag>}
                title={skill.name}
                linkProps={
                  skill.repository?.startsWith('https://') ? { href: skill.repository } : undefined
                }
                meta={t('builtins.builtin-skill-store.render.installCount', {
                  count: skill.installCount,
                })}
              />
            ))}
          </ToolResultList>
        )}
      </ToolResult>
    );
  },
);

SearchSkill.displayName = 'SearchSkill';

export default SearchSkill;
