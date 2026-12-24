import { describe, expect, it, vi } from 'vitest';

import { createLocalNetworkWatch } from '../localNetwork';

describe('createLocalNetworkWatch', () => {
  it('reports the first send macOS refused with EHOSTUNREACH, once per session', () => {
    const onBlocked = vi.fn();
    const watch = createLocalNetworkWatch(onBlocked);

    watch.onLog('Warning', 'juice: Send failed, errno=65');
    watch.onLog('Warning', 'juice: Send failed, errno=65');
    expect(onBlocked).toHaveBeenCalledTimes(1);

    watch.reset();
    watch.onLog('Warning', 'juice: Send failed, errno=65');
    expect(onBlocked).toHaveBeenCalledTimes(2);
  });

  it('ignores other send failures', () => {
    const onBlocked = vi.fn();
    const watch = createLocalNetworkWatch(onBlocked);

    watch.onLog('Warning', 'juice: Send failed, errno=49');
    watch.onLog('Warning', 'juice: Send failed, errno=650');
    watch.onLog('Error', 'juice: Failed to send STUN Binding response');
    expect(onBlocked).not.toHaveBeenCalled();
  });
});
