import { describe, expect, it } from 'vitest';

import { groupDevicesByPresence } from './devicePresenceGroups';

const device = (id: string, over: Record<string, unknown> = {}) =>
  ({ channels: [], deviceId: id, ...over }) as any;
const on = (id: string) => device(id, { channels: [{ channel: 'desktop' }] });

describe('groupDevicesByPresence', () => {
  it('splits online from offline, keeping the order within each', () => {
    const groups = groupDevicesByPresence([device('a'), on('b'), device('c'), on('d')]);
    expect(groups?.online.map((d) => d.deviceId)).toEqual(['b', 'd']);
    expect(groups?.offline.map((d) => d.deviceId)).toEqual(['a', 'c']);
  });

  it('does not group when every device is in one group', () => {
    expect(groupDevicesByPresence([on('a'), on('b')])).toBeNull();
    expect(groupDevicesByPresence([device('a'), device('b')])).toBeNull();
  });

  // A reload paints the persisted list before presence arrives; grouping it
  // would move every row once the server answers.
  it('does not group while presence is still unknown', () => {
    expect(groupDevicesByPresence([on('a'), device('b', { onlineUnknown: true })])).toBeNull();
  });
});
