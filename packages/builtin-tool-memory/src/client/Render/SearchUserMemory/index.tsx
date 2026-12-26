'use client';

import {
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SearchMemoryParams, SearchUserMemoryState } from '../../../types';

interface MemoryItem {
  /** What was remembered. */
  content?: string | null;
  id: string;
  /** What it is about, when the memory has a name. */
  title?: string | null;
}

/** Memories that were recalled, by layer. Each one shows what it says, in full. */
const SearchUserMemoryRender = memo<BuiltinRenderProps<SearchMemoryParams, SearchUserMemoryState>>(
  ({ pluginState }) => {
    const { t } = useTranslation('plugin');

    const groups: { items: MemoryItem[]; key: string; label: string }[] = [
      {
        items: (pluginState?.preferences ?? []).map(({ conclusionDirectives, id }) => ({
          content: conclusionDirectives,
          id,
        })),
        key: 'preferences',
        label: t('builtins.lobe-user-memory.render.preferences'),
      },
      {
        items: (pluginState?.identities ?? []).map(({ description, id, relationship, role }) => ({
          content: description,
          id,
          title: role || relationship,
        })),
        key: 'identities',
        label: t('builtins.lobe-user-memory.render.identities'),
      },
      {
        items: (pluginState?.contexts ?? []).map(({ description, id, title }) => ({
          content: description,
          id,
          title,
        })),
        key: 'contexts',
        label: t('builtins.lobe-user-memory.render.contexts'),
      },
      {
        items: (pluginState?.activities ?? []).map(({ id, narrative, notes }) => ({
          content: narrative,
          id,
          title: notes,
        })),
        key: 'activities',
        label: t('builtins.lobe-user-memory.render.activities'),
      },
    ].filter(({ items }) => items.length > 0);

    return (
      <ToolResult>
        {groups.length === 0 && (
          <ToolResultEmpty>{t('builtins.lobe-user-memory.inspector.noResults')}</ToolResultEmpty>
        )}
        {groups.map(({ items, key, label }) => (
          <ToolResultList key={key} label={`${label} ${items.length}`}>
            {items.map(({ content, id, title }) => (
              <ToolResultRow
                wrap
                description={title && content}
                descriptionRows={3}
                key={id}
                title={title || content}
              />
            ))}
          </ToolResultList>
        ))}
      </ToolResult>
    );
  },
);

SearchUserMemoryRender.displayName = 'SearchUserMemoryRender';

export default SearchUserMemoryRender;
