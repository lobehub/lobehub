import { DIVIDER_KEY, type MessageActionSlot } from './types';

const ID_ACTIONS = ['copyMessageId', 'copyOperationId'];

interface IdGroupOptions {
  /** Further developer-facing actions for the submenu; a flat list leaves them out. */
  advanced?: string[];
  /** List the ids directly instead of nesting them under Advanced. */
  flat: boolean;
}

/**
 * Where the id group goes: in front of the divider that opens the group holding
 * Delete, so a debugging aid never reads as part of the destructive actions.
 * `keys` are the menu's entries in order, dividers as `'divider'`.
 */
export const idGroupIndex = (keys: string[]): number => {
  const del = keys.indexOf('del');
  if (del === -1) return keys.length;
  return Math.max(keys.lastIndexOf(DIVIDER_KEY, del), 0);
};

/**
 * Adds the message / operation id entries to a message menu.
 *
 * The action bar calls this for every menu it renders, so the role lists and the
 * per-agent overrides must not list the ids themselves: an override replaces a
 * whole menu, and used to drop them that way.
 */
export const withIdGroup = (
  menu: MessageActionSlot[],
  { advanced = [], flat }: IdGroupOptions,
): MessageActionSlot[] => {
  const group: MessageActionSlot[] = flat
    ? ID_ACTIONS
    : [{ children: [...ID_ACTIONS, ...advanced], key: 'advanced' }];
  const index = idGroupIndex(menu.map((slot) => (typeof slot === 'string' ? slot : slot.key)));

  return [...menu.slice(0, index), DIVIDER_KEY, ...group, ...menu.slice(index)];
};
