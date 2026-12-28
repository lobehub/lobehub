'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ModelIcon } from '@lobehub/icons';
import { Flexbox, Tag } from '@lobehub/ui';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  TOOL_RESULT_FOLD_MAX_HEIGHT,
  ToolResult,
  ToolResultEmpty,
  ToolResultFields,
  ToolResultList,
  ToolResultRow,
} from '../ToolResult';

export interface ModelListProps {
  empty: string;
  providers: {
    id: string;
    models: {
      description?: string;
      displayName?: string;
      id: string;
      meta?: ReactNode;
      tags?: string[];
    }[];
    name?: string;
  }[];
}

/** Models that can be used, a list per provider. */
export const ModelList = memo<ModelListProps>(({ empty, providers }) => {
  const filled = providers.filter(({ models }) => models.length > 0);

  return (
    <ToolResult>
      {filled.length === 0 && <ToolResultEmpty>{empty}</ToolResultEmpty>}
      {filled.map((provider) => (
        <ToolResultList
          key={provider.id}
          label={`${provider.name || provider.id} ${provider.models.length}`}
        >
          {provider.models.map(({ description, displayName, id, meta, tags }) => (
            <ToolResultRow
              description={description || (displayName && displayName !== id ? id : undefined)}
              icon={<ModelIcon model={id} size={ICON_SIZE.xl} />}
              key={id}
              meta={meta}
              title={displayName || id}
              tags={tags?.map((tag) => (
                <Tag key={tag}>{tag}</Tag>
              ))}
            />
          ))}
        </ToolResultList>
      ))}
    </ToolResult>
  );
});

ModelList.displayName = 'ModelListRender';

const toText = (value: unknown) =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));

export interface ModelParametersProps {
  empty: string;
  /** What else is known of the model, such as how long it takes. */
  facts?: { label: string; value?: ReactNode }[];
  parameters?: object;
}

/** What a model takes. A parameter unfolds to the values it allows. */
export const ModelParameters = memo<ModelParametersProps>(({ empty, facts = [], parameters }) => {
  const { t } = useTranslation('plugin');
  const entries = Object.entries(parameters ?? {}).filter(
    (entry): entry is [string, Record<string, unknown>] =>
      !!entry[1] && typeof entry[1] === 'object',
  );

  return (
    <ToolResult>
      <ToolResultFields items={facts} />
      {entries.length === 0 ? (
        <ToolResultEmpty>{empty}</ToolResultEmpty>
      ) : (
        <ToolResultList maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}>
          {entries.map(([name, { default: initial, description, ...rules }]) => {
            const items = Object.entries(rules)
              .filter(([, value]) => value !== undefined)
              .map(([label, value]) => ({
                label,
                value: Array.isArray(value) ? (
                  <Flexbox horizontal gap={4} wrap={'wrap'}>
                    {value.map((item) => (
                      <Tag key={toText(item)}>{toText(item)}</Tag>
                    ))}
                  </Flexbox>
                ) : (
                  toText(value)
                ),
              }));

            return (
              <ToolResultRow
                description={typeof description === 'string' ? description : undefined}
                detail={items.length > 0 && <ToolResultFields items={items} />}
                key={name}
                title={name}
                meta={
                  initial !== undefined &&
                  initial !== null &&
                  initial !== '' &&
                  !(Array.isArray(initial) && initial.length === 0) &&
                  t('toolResult.model.default', { value: toText(initial) })
                }
              />
            );
          })}
        </ToolResultList>
      )}
    </ToolResult>
  );
});

ModelParameters.displayName = 'ModelParametersRender';
