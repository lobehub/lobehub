'use client';

import { ToolResultFields, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import { Flexbox, Tag } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

const Tags = ({ items }: { items: string[] }) => (
  <Flexbox horizontal gap={4} wrap={'wrap'}>
    {items.map((item) => (
      <Tag key={item}>{item}</Tag>
    ))}
  </Flexbox>
);

export interface AgentConfigSectionsProps {
  /** The prompt is still being written. */
  animated?: boolean;
  description?: string;
  model?: string;
  plugins?: string[];
  provider?: string;
  systemRole?: string;
  tags?: string[];
  title?: string;
}

/** How an agent is set up, as sections of a `ToolResult`: created, read and updated look alike. */
export const AgentConfigSections = memo<AgentConfigSectionsProps>(
  ({ animated, description, model, plugins, provider, systemRole, tags, title }) => {
    const { t } = useTranslation('plugin');

    return (
      <>
        <ToolResultFields
          items={[
            { label: t('toolResult.agent.title'), value: title },
            { label: t('toolResult.agent.description'), value: description },
            {
              label: t('toolResult.agent.model'),
              value: [provider, model].filter(Boolean).join('/'),
            },
            {
              label: t('toolResult.agent.plugins'),
              value: !!plugins?.length && <Tags items={plugins} />,
            },
            { label: t('toolResult.agent.tags'), value: !!tags?.length && <Tags items={tags} /> },
          ]}
        />
        {systemRole && (
          <ToolResultText
            animated={animated}
            label={t('toolResult.agent.systemRole')}
            maxHeight={animated ? false : undefined}
          >
            {systemRole}
          </ToolResultText>
        )}
      </>
    );
  },
);

AgentConfigSections.displayName = 'AgentConfigSections';
