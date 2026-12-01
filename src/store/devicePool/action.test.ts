import type { DevicePoolListItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { reorderPoolMembers } from './action';

const pool = {
  members: [
    { gatewayDeviceId: 'a', id: 'm-a', priority: 0 },
    { gatewayDeviceId: null, id: 'm-hidden', priority: 1 },
    { gatewayDeviceId: 'b', id: 'm-b', priority: 2 },
  ],
} as unknown as DevicePoolListItem;

describe('reorderPoolMembers', () => {
  it('follows the dragged gateway ids and keeps unnamed members after, renumbered', () => {
    expect(reorderPoolMembers(pool, ['b', 'a']).members.map((m) => [m.id, m.priority])).toEqual([
      ['m-b', 0],
      ['m-a', 1],
      ['m-hidden', 2],
    ]);
  });
});
