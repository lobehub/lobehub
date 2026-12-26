import type { MoveLocalFilesParams } from '@lobechat/electron-client-ipc';

type MoveItem = MoveLocalFilesParams['items'][number];

/**
 * The move items to show, and every path among them to check against the
 * working directory. Approval cards render tool-call args as they stream in,
 * so `items`, or its last entry, may not have arrived yet.
 */
export const getMoveItems = (args: Partial<MoveLocalFilesParams> | undefined) => {
  const items: MoveItem[] = Array.isArray(args?.items)
    ? args.items.filter((item): item is MoveItem => !!item && typeof item === 'object')
    : [];

  return { items, paths: items.flatMap((item) => [item.oldPath, item.newPath]) };
};
