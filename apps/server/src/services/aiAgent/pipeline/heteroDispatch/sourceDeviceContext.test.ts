import { describe, expect, it } from 'vitest';

import { formatSourceDeviceContext } from './sourceDeviceContext';

describe('formatSourceDeviceContext', () => {
  it('is empty without a source device', () => {
    expect(formatSourceDeviceContext(undefined)).toBeUndefined();
    expect(formatSourceDeviceContext({ id: '' })).toBeUndefined();
  });

  it('names the device and how to reach it with lh device exec', () => {
    const text = formatSourceDeviceContext({
      id: 'dev-1',
      name: 'Arvin "MBP"',
      platform: 'darwin',
    })!;

    expect(text).toContain(
      '<sent_from_device id="dev-1" name="Arvin &quot;MBP&quot;" os="darwin" />',
    );
    expect(text).toContain('lh device exec dev-1 -- <command>');
  });
});
