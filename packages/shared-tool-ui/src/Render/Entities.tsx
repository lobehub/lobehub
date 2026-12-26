'use client';

import { fromNow } from '@lobechat/utils/time';
import { ActionIcon, Icon, Tag } from '@lobehub/ui';
import { ExternalLink, Link2 } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  TOOL_RESULT_FOLD_MAX_HEIGHT,
  ToolResult,
  ToolResultCode,
  ToolResultEmpty,
  ToolResultFields,
  ToolResultList,
  ToolResultOutput,
  ToolResultRow,
  ToolResultText,
} from '../ToolResult';

export interface Entity {
  description?: string;
  fields: { key: string; label: string; value: string }[];
  id?: string;
  /** What it is, when a list can mix several: `Pull request`, `Branch`. */
  kind?: string;
  links: { title: string; url: string }[];
  state?: string;
  title?: string;
  /** ISO time of the last change. */
  updatedAt?: string;
  url?: string;
}

const EntityDetail = memo<{ entity: Entity }>(({ entity: { description, fields, links } }) => (
  <>
    <ToolResultFields items={fields} />
    {description && <ToolResultText>{description}</ToolResultText>}
    {links.length > 0 && (
      <ToolResultList>
        {links.map(({ title, url }) => (
          <ToolResultRow
            icon={<Icon icon={Link2} />}
            key={`${title}:${url}`}
            linkProps={{ href: url }}
            title={title}
          />
        ))}
      </ToolResultList>
    )}
  </>
));

EntityDetail.displayName = 'EntityDetail';

const EntityRow = memo<{ entity: Entity; fold?: boolean }>(({ entity, fold }) => {
  const { t } = useTranslation('plugin');
  const { description, fields, id, kind, links, state, title, updatedAt, url } = entity;
  const name = title || id || (fold ? description : undefined) || url;
  if (!name) return null;

  // The line shows the first few fields without their labels: all of them are in the detail.
  const hasDetail = !!description || fields.length > 0 || links.length > 0;

  return (
    <ToolResultRow
      detail={fold && hasDetail && <EntityDetail entity={entity} />}
      linkProps={url && !(fold && hasDetail) ? { href: url } : undefined}
      meta={updatedAt && fromNow(updatedAt)}
      tags={state && <Tag>{state}</Tag>}
      title={name}
      actions={
        fold &&
        hasDetail &&
        url && (
          <a href={url} rel={'noreferrer'} target={'_blank'}>
            <ActionIcon icon={ExternalLink} size={'small'} title={t('toolResult.openLink')} />
          </a>
        )
      }
      description={[
        kind,
        title && id,
        ...(fold ? fields.slice(0, 3).map(({ value }) => value) : []),
      ]
        .filter(Boolean)
        .join(' · ')}
    />
  );
});

EntityRow.displayName = 'EntityRow';

export interface EntityResultProps {
  /** Shown when the call answered with an empty collection. */
  empty?: string;
  entities: Entity[];
  errorText?: string;
  /** An answer in a shape nothing here can draw. */
  rawJson?: string;
  text?: string;
}

/**
 * Issues, pull requests, projects, comments: what a tracker or a code host
 * answered. One is shown whole, several are rows that unfold.
 */
export const EntityResult = memo<EntityResultProps>(
  ({ empty, entities, errorText, rawJson, text }) => {
    const { t } = useTranslation('plugin');

    return (
      <ToolResult>
        {entities.length > 0 && (
          <ToolResultList maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}>
            {entities.map((entity, index) => (
              <EntityRow entity={entity} fold={entities.length > 1} key={index} />
            ))}
          </ToolResultList>
        )}
        {entities.length === 1 && <EntityDetail entity={entities[0]} />}
        {empty && <ToolResultEmpty>{empty}</ToolResultEmpty>}
        {text && <ToolResultOutput>{text}</ToolResultOutput>}
        {rawJson && <ToolResultCode language={'json'}>{rawJson}</ToolResultCode>}
        {errorText && (
          <ToolResultOutput error label={t('toolResult.error')}>
            {errorText}
          </ToolResultOutput>
        )}
      </ToolResult>
    );
  },
);

EntityResult.displayName = 'EntityResult';
