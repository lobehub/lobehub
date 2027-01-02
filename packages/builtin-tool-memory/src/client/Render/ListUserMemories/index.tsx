'use client';

import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListUserMemoriesParams, ListUserMemoriesState } from '../../../types';

const LAYER_LABEL_KEYS = {
  activity: 'builtins.builtin-user-memory.render.activities',
  context: 'builtins.builtin-user-memory.render.contexts',
  identity: 'builtins.builtin-user-memory.render.identities',
  preference: 'builtins.builtin-user-memory.render.preferences',
} as const;

const ListUserMemoriesRender = memo<
  BuiltinRenderProps<ListUserMemoriesParams, ListUserMemoriesState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');

  const items = pluginState?.items ?? [];
  if (items.length === 0) return null;

  const layer = pluginState?.layer;
  const layerKey = layer && layer in LAYER_LABEL_KEYS ? LAYER_LABEL_KEYS[layer] : undefined;
  const layerLabel = layerKey ? t(layerKey) : layer || '';
  const total = pluginState?.total ?? items.length;
  const countSuffix = total > items.length ? `${items.length}/${total}` : `${items.length}`;

  return (
    <ToolResult>
      <ToolResultList label={`${layerLabel} ${countSuffix}`.trim()}>
        {items.map((item) => {
          const title = item.title || item.role || item.relationship || item.notes;
          const content = item.content || item.feedback;
          return (
            <ToolResultRow
              wrap
              description={title && content}
              descriptionRows={3}
              key={item.id}
              title={title || content || item.id}
            />
          );
        })}
      </ToolResultList>
    </ToolResult>
  );
});

ListUserMemoriesRender.displayName = 'ListUserMemoriesRender';

export default ListUserMemoriesRender;
