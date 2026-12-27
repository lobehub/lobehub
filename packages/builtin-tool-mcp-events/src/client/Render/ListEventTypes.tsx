'use client';

import {
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
  ToolResultRow,
  ToolResultSection,
  ToolResultStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Tag } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListEventTypesArgs, ListEventTypesState, McpEventTypeItem } from '../../types';
import ConnectorEventLabel from '../components/ConnectorEventLabel';
import ToolError from '../components/ToolError';
import { getToolError } from '../toolError';

const groupByConnector = (items: McpEventTypeItem[]) => {
  const groups = new Map<string, { items: McpEventTypeItem[]; name: string }>();
  for (const item of items) {
    const group = groups.get(item.connector.identifier) ?? { items: [], name: item.connector.name };
    group.items.push(item);
    groups.set(item.connector.identifier, group);
  }
  return [...groups.entries()];
};

/**
 * The events the agent can subscribe to, a list per connector. An event that
 * cannot be delivered by webhook stays in the list, marked, so the user sees why
 * the agent did not pick it; a connector that failed to answer is named rather
 * than silently missing.
 */
const ListEventTypesRender = memo<BuiltinRenderProps<ListEventTypesArgs, ListEventTypesState>>(
  ({ pluginError, pluginState }) => {
    const { t } = useTranslation('plugin');
    const error = getToolError(pluginState, pluginError);

    if (error)
      return (
        <ToolResult>
          <ToolResultSection>
            <ToolError error={error} />
          </ToolResultSection>
        </ToolResult>
      );
    if (!pluginState?.eventTypes) return null;

    const groups = groupByConnector(pluginState.eventTypes);
    const failures = pluginState.errors ?? [];

    return (
      <ToolResult>
        {groups.length === 0 && failures.length === 0 && (
          <ToolResultEmpty>
            {t('builtins.builtin-mcp-events.render.eventTypesEmpty')}
          </ToolResultEmpty>
        )}
        {groups.map(([identifier, group]) => (
          <ToolResultList
            key={identifier}
            label={<ConnectorEventLabel fallbackName={group.name} identifier={identifier} />}
          >
            {group.items.map((item) => (
              <ToolResultRow
                description={item.description}
                key={item.name}
                title={item.name}
                tags={
                  !item.subscribable && (
                    <Tag>{t('builtins.builtin-mcp-events.render.notSubscribable')}</Tag>
                  )
                }
              />
            ))}
          </ToolResultList>
        ))}
        {failures.map((failure) => (
          <ToolResultStatus
            key={failure.connector}
            tone={'error'}
            title={t('builtins.builtin-mcp-events.render.connectorError', {
              connector: failure.connector,
            })}
          >
            {failure.message}
          </ToolResultStatus>
        ))}
      </ToolResult>
    );
  },
);

ListEventTypesRender.displayName = 'ListEventTypesRender';

export default ListEventTypesRender;
