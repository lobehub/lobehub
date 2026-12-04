import { describe, expect, it } from 'vitest';

import { channelMessageCredentials } from './channelCredential';

describe('channelMessageCredentials', () => {
  it('keeps references only, never other fields a client stored', () => {
    expect(
      channelMessageCredentials({
        credentials: [{ key: 'db', name: 'DB', value: 'secret' }, { key: '' }, null, 'db'],
      }),
    ).toEqual([{ key: 'db', name: 'DB' }]);
    expect(channelMessageCredentials({ credentials: 'db' })).toEqual([]);
    expect(channelMessageCredentials(null)).toEqual([]);
  });
});
