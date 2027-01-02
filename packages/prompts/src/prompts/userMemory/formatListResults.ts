import type { ListMemoriesResult, ListMemoryItem } from '@lobechat/types';
import { LayersEnum } from '@lobechat/types';

const formatDate = (value?: string | Date | null) => {
  if (!value) return undefined;

  return value instanceof Date ? value.toISOString() : value;
};

const formatTags = (tags?: string[] | null) =>
  Array.isArray(tags) && tags.length > 0 ? tags.join(', ') : undefined;

const formatListItem = (layer: LayersEnum, item: ListMemoryItem): string => {
  const attrs: string[] = [`id="${item.id || ''}"`];

  if (item.title) attrs.push(`title="${item.title}"`);
  if (item.type) attrs.push(`type="${item.type}"`);
  if (item.status) attrs.push(`status="${item.status}"`);

  if (layer === LayersEnum.Context) {
    if (item.scoreUrgency !== null && item.scoreUrgency !== undefined) {
      attrs.push(`urgency=${item.scoreUrgency}`);
    }
    if (item.scoreImpact !== null && item.scoreImpact !== undefined) {
      attrs.push(`impact=${item.scoreImpact}`);
    }
  } else if (layer === LayersEnum.Preference) {
    if (item.scorePriority !== null && item.scorePriority !== undefined) {
      attrs.push(`priority=${item.scorePriority}`);
    }
  } else if (layer === LayersEnum.Identity) {
    if (item.relationship) attrs.push(`relationship="${item.relationship}"`);
    if (item.role) attrs.push(`role="${item.role}"`);
  } else if (layer === LayersEnum.Activity) {
    const startsAt = formatDate(item.startsAt);
    if (startsAt) attrs.push(`startsAt="${startsAt}"`);
    const endsAt = formatDate(item.endsAt);
    if (endsAt) attrs.push(`endsAt="${endsAt}"`);
    if (item.timezone) attrs.push(`timezone="${item.timezone}"`);
  }

  const capturedAt = formatDate(item.capturedAt);
  if (capturedAt) attrs.push(`capturedAt="${capturedAt}"`);

  const tags = formatTags(item.tags);
  if (tags) attrs.push(`tags="${tags}"`);

  if (layer === LayersEnum.Activity) {
    const children: string[] = [];
    if (item.feedback) children.push(`    <feedback>${item.feedback}</feedback>`);
    if (item.content) children.push(`    <narrative>${item.content}</narrative>`);
    if (item.notes) children.push(`    <notes>${item.notes}</notes>`);
    const body = children.length > 0 ? `\n${children.join('\n')}\n  ` : '';
    return `  <activity ${attrs.join(' ')}>${body}</activity>`;
  }

  const tagName =
    layer === LayersEnum.Context
      ? 'context'
      : layer === LayersEnum.Identity
        ? 'identity'
        : 'preference';

  return `  <${tagName} ${attrs.join(' ')}>${item.content || ''}</${tagName}>`;
};

/**
 * Format paginated user memory list results as XML for LLM consumption.
 * Always exposes each item's layer id (`id="..."`) alongside pagination metadata
 * so the model can paginate and pass exact layer ids to update/remove APIs.
 */
export const formatMemoryListResults = (result: ListMemoriesResult): string => {
  const { hasMore, items, layer, page, pageSize, total } = result;
  const header = `layer="${layer}" page="${page}" pageSize="${pageSize}" returned="${items.length}" total="${total}" hasMore="${hasMore}"`;

  if (items.length === 0) {
    return `<memories ${header}>\n  <status>No memories found in this layer.</status>\n</memories>`;
  }

  const itemsXml = items.map((item) => formatListItem(layer, item)).join('\n');

  return `<memories ${header}>\n${itemsXml}\n</memories>`;
};
