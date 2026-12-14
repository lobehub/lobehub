import { describe, expect, it } from 'vitest';

import { buildTopicMachineMovePatch } from './topicMachineMovePatch';

const onA = { boundDeviceId: 'device-a', heteroSessionId: 'sess-a', workingDirectory: '/repo' };

describe('buildTopicMachineMovePatch', () => {
  it('stashes nothing for a topic with no session or directory on its machine', () => {
    const patch = buildTopicMachineMovePatch({ boundDeviceId: 'device-a' }, 'device-a', 'device-b');

    expect(patch).toHaveProperty('heteroSessionCarryover', undefined);
    expect(patch.boundDeviceId).toBe('device-b');
  });

  it('stashes the session when the topic leaves for a target that names no machine', () => {
    const patch = buildTopicMachineMovePatch(onA, 'device-a', undefined);

    expect(patch.boundDeviceId).toBeUndefined();
    expect(patch.heteroSessionCarryover).toMatchObject({
      fromDeviceId: 'device-a',
      heteroSessionId: 'sess-a',
      workingDirectory: '/repo',
    });
    expect(patch.heteroSessionId).toBeUndefined();
  });

  // The sandbox leg left no pin, so only the stash knows where the session lives.
  it('restores the stash when a topic parked on the sandbox comes back to its machine', () => {
    const parked = buildTopicMachineMovePatch(onA, 'device-a', undefined);
    const patch = buildTopicMachineMovePatch(
      { heteroSessionCarryover: parked.heteroSessionCarryover },
      undefined,
      'device-a',
    );

    expect(patch).toMatchObject({ ...onA, heteroSessionCarryover: undefined });
    expect(patch).toHaveProperty('heteroSessionCarryover', undefined);
  });
});
