import { describe, expect, it, vi } from 'vitest';

import { buildPortalMoreMenuItems } from './buildItems';
import { type PortalMoreMenuConfig } from './types';

const t = (key: string) => `t:${key}`;

const build = (
  config: PortalMoreMenuConfig | undefined,
  copy = vi.fn(),
  options?: { mobile?: boolean },
) => buildPortalMoreMenuItems(config, { copy, mobile: options?.mobile, t });

const keysOf = (items: ReturnType<typeof build>) =>
  items.map((item) => (item && 'type' in item && item.type === 'divider' ? '|' : item?.key));

const childKeysOf = (item: ReturnType<typeof build>[number]) =>
  item && 'children' in item && item.children ? item.children.map((child) => child?.key) : [];

describe('buildPortalMoreMenuItems', () => {
  it('renders nothing without a config or with no capability declared', () => {
    expect(build(undefined)).toEqual([]);
    expect(build({})).toEqual([]);
  });

  it('puts lead items first, as their own group', () => {
    const items = build({
      copyId: 'id_1',
      extraItems: [{ key: 'extra', label: 'Extra' }],
      leadItems: [{ key: 'edit', label: 'Edit' }],
      rename: vi.fn(),
    });

    expect(keysOf(items)).toEqual(['edit', '|', 'rename', '|', 'copyId', '|', 'extra']);
  });

  it('orders every capability in the shared fixed order with group dividers', () => {
    const items = build({
      copyId: 'id_1',
      copyLink: 'https://app.lobehub.com/x',
      delete: vi.fn(),
      extraItems: [{ key: 'download', label: 'Download' }],
      openInPage: vi.fn(),
      refresh: vi.fn(),
      rename: vi.fn(),
    });

    expect(keysOf(items)).toEqual([
      'rename',
      '|',
      'copy',
      'openInPage',
      'refresh',
      '|',
      'download',
      '|',
      'delete',
    ]);
    expect(items[2]).toMatchObject({ key: 'copy', label: 't:copy' });
    expect(childKeysOf(items[2])).toEqual(['copyLink', 'copyId']);
  });

  it('places copy path right after copy id inside the copy submenu when multiple copy items exist', () => {
    const items = build({ copyId: 'id_1', copyPath: '/repo/a.ts', refresh: vi.fn() });

    expect(keysOf(items)).toEqual(['copy', 'refresh']);
    expect((items[0] as any).children).toMatchObject([
      { key: 'copyId', label: 't:moreMenu.copyMenu.id' },
      { key: 'copyPath', label: 't:moreMenu.copyMenu.path' },
    ]);
  });

  it('keeps copy items flat with full labels on mobile surfaces', () => {
    const items = build(
      { copyId: 'id_1', copyLink: 'https://app.lobehub.com/x', copyPath: '/repo/a.ts' },
      vi.fn(),
      { mobile: true },
    );

    expect(keysOf(items)).toEqual(['copyLink', 'copyId', 'copyPath']);
    expect(items).toMatchObject([
      { key: 'copyLink', label: 't:moreMenu.copyLink' },
      { key: 'copyId', label: 't:moreMenu.copyId' },
      { key: 'copyPath', label: 't:moreMenu.copyPath' },
    ]);
  });

  it('copies a path with its own label and success message', () => {
    const copy = vi.fn();
    const [item] = build({ copyPath: '/repo/a.ts' }, copy);

    expect(item).toMatchObject({ label: 't:moreMenu.copyPath' });
    (item as any).onClick();
    expect(copy).toHaveBeenCalledWith('/repo/a.ts', 'moreMenu.copyPathSuccess');
  });

  it('hands the copy-link follow-up to the copier so it can replace the plain confirmation', () => {
    const copy = vi.fn();
    const onLinkCopied = vi.fn();
    const [item] = build({ copyLink: 'https://app.lobehub.com/x', onLinkCopied }, copy);

    (item as any).onClick();
    expect(copy).toHaveBeenCalledWith(
      'https://app.lobehub.com/x',
      'moreMenu.copyLinkSuccess',
      onLinkCopied,
    );
  });

  it('ignores the declaration order of the config', () => {
    const items = build({
      delete: vi.fn(),
      refresh: vi.fn(),
      copyId: 'id_1',
      rename: vi.fn(),
    });

    expect(keysOf(items)).toEqual(['rename', '|', 'copyId', 'refresh', '|', 'delete']);
  });

  it('hides unsupported capabilities instead of disabling them', () => {
    const items = build({ copyId: 'id_1', copyLink: undefined, delete: undefined });

    expect(keysOf(items)).toEqual(['copyId']);
    expect(items.some((item) => item && 'disabled' in item && item.disabled)).toBe(false);
  });

  it('drops the divider of an empty group (no leading or doubled dividers)', () => {
    expect(keysOf(build({ delete: vi.fn(), refresh: vi.fn() }))).toEqual([
      'refresh',
      '|',
      'delete',
    ]);
    expect(keysOf(build({ delete: vi.fn() }))).toEqual(['delete']);
    expect(keysOf(build({ extraItems: [], rename: vi.fn() }))).toEqual(['rename']);
  });

  it('labels items from the portal namespace and marks delete as danger', () => {
    const items = build({ delete: vi.fn(), rename: vi.fn() });

    expect(items[0]).toMatchObject({ label: 't:moreMenu.rename' });
    expect(items.at(-1)).toMatchObject({ danger: true, label: 't:moreMenu.delete' });
  });

  it('copies link and id with their own success messages from the copy submenu', () => {
    const copy = vi.fn();
    const [copyMenu] = build({ copyId: 'id_1', copyLink: 'https://app.lobehub.com/x' }, copy);
    const children = (copyMenu as any).children;

    expect(children).toMatchObject([
      { key: 'copyLink', label: 't:moreMenu.copyMenu.link' },
      { key: 'copyId', label: 't:moreMenu.copyMenu.id' },
    ]);

    children[0].onClick();
    children[1].onClick();

    expect(copy).toHaveBeenNthCalledWith(
      1,
      'https://app.lobehub.com/x',
      'moreMenu.copyLinkSuccess',
      undefined,
    );
    expect(copy).toHaveBeenNthCalledWith(2, 'id_1', 'moreMenu.copyIdSuccess');
  });

  it('wires action capabilities straight to their handlers', () => {
    const config = {
      delete: vi.fn(),
      openInPage: vi.fn(),
      refresh: vi.fn(),
      rename: vi.fn(),
    };
    const items = build(config);
    const byKey = (key: string) => items.find((item) => item?.key === key) as any;

    byKey('rename').onClick();
    byKey('openInPage').onClick();
    byKey('refresh').onClick();
    byKey('delete').onClick();

    expect(config.rename).toHaveBeenCalledOnce();
    expect(config.openInPage).toHaveBeenCalledOnce();
    expect(config.refresh).toHaveBeenCalledOnce();
    expect(config.delete).toHaveBeenCalledOnce();
  });
});
