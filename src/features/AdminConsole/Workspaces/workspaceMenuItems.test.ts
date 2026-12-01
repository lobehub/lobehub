import type { TFunction } from 'i18next';
import { describe, expect, it, vi } from 'vitest';

import { buildWorkspaceMenuItems } from './workspaceMenuItems';

/**
 * Stands in for the i18n `t` and echoes the key it was asked for, so the test
 * asserts which locale key a menu item shows rather than a translated string.
 */
const echoT = ((key: string) => key) as unknown as TFunction<'adminConsole'>;

const build = (onDelete = vi.fn(), onRename = vi.fn()) =>
  buildWorkspaceMenuItems({ onDelete, onRename, t: echoT });

/** Menu items are a union: divider entries carry `type` instead of `key`. */
const labelOf = (item: unknown) => (item as { label?: unknown }).label;

const clickItem = (item: unknown) => (item as { onClick?: () => void }).onClick?.();

describe('buildWorkspaceMenuItems', () => {
  it('offers rename and delete for a workspace row', () => {
    const items = build();

    expect(items.map((item) => ('key' in item ? item.key : item.type))).toEqual([
      'rename',
      'divider',
      'delete',
    ]);
    expect(labelOf(items[0])).toBe('workspaces.rename');
    expect(labelOf(items[2])).toBe('workspaces.delete');
  });

  it('marks delete as destructive so it does not look like its neighbour', () => {
    const items = build();

    expect(items[2]).toMatchObject({ danger: true });
    expect(items[0]).not.toHaveProperty('danger');
  });

  it('routes each item to the action it belongs to', () => {
    const onDelete = vi.fn();
    const onRename = vi.fn();
    const [rename, , remove] = build(onDelete, onRename);

    clickItem(rename);
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();

    clickItem(remove);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
