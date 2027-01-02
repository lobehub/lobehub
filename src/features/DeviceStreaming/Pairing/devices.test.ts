import type { DeviceListItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { unlistedGrants } from './devices';

const device = (deviceId: string) => ({ deviceId }) as DeviceListItem;
const grant = (deviceId: string, name: string) => ({ deviceId, grantedAt: 1, name });

describe('unlistedGrants', () => {
  it('keeps the grants no listed device accounts for, so each can still be revoked', () => {
    expect(
      unlistedGrants(
        [grant('air', 'Air'), grant('gone', 'Old Mac')],
        [device('air'), device('pc')],
      ),
    ).toEqual([grant('gone', 'Old Mac')]);
  });

  it('keeps every grant while the device list is missing', () => {
    expect(unlistedGrants([grant('air', 'Air')], undefined)).toEqual([grant('air', 'Air')]);
    expect(unlistedGrants(undefined, [device('air')])).toEqual([]);
  });
});
