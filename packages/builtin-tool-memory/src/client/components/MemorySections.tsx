'use client';

import {
  ToolResult,
  ToolResultFields,
  type ToolResultFieldsProps,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import { Flexbox, Tag, Tooltip } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { MemoryEntity } from './memoryArgs';

const TagList = memo<{ tags: string[] }>(({ tags }) => (
  <Flexbox horizontal gap={4} wrap={'wrap'}>
    {tags.map((tag, index) => (
      <Tag key={index}>{tag}</Tag>
    ))}
  </Flexbox>
));

TagList.displayName = 'MemoryTagList';

export interface MemorySectionsProps {
  /** People, places, and things the memory is about. */
  entities?: MemoryEntity[];
  /** What only this kind of memory has: a time, a role, a score. */
  fields?: ToolResultFieldsProps['items'];
  loading?: boolean;
  tags?: string[];
  /** What was remembered, most telling first. The first one needs no label. */
  texts: { label: string; value?: string }[];
}

/**
 * A memory, whichever layer it was written to: what was remembered, then its
 * facts as label and value. The title row carries the memory's own title.
 */
export const MemorySections = memo<MemorySectionsProps>(
  ({ entities = [], fields = [], loading, tags = [], texts }) => {
    const { t } = useTranslation('plugin');
    // The model often writes the summary again as the description.
    const written = texts.filter(
      ({ value }, index) => value && texts.findIndex((text) => text.value === value) === index,
    );

    return (
      <ToolResult>
        {written.map(({ label, value }, index) => (
          <ToolResultText
            animated={loading}
            follow={loading}
            key={label}
            label={index > 0 && label}
          >
            {value!}
          </ToolResultText>
        ))}
        <ToolResultFields
          items={[
            ...fields,
            {
              label: t('builtins.builtin-user-memory.field.involved'),
              value: entities.length > 0 && (
                <Flexbox horizontal gap={4} wrap={'wrap'}>
                  {entities.map(({ extra, name }, index) => {
                    const tag = <Tag key={index}>{name}</Tag>;
                    // `extra` is raw JSON metadata, so it stays on hover only.
                    return extra ? (
                      <Tooltip key={index} title={extra}>
                        {tag}
                      </Tooltip>
                    ) : (
                      tag
                    );
                  })}
                </Flexbox>
              ),
            },
            {
              label: t('toolResult.agent.tags'),
              value: tags.length > 0 && <TagList tags={tags} />,
            },
          ]}
        />
      </ToolResult>
    );
  },
);

MemorySections.displayName = 'MemorySections';
