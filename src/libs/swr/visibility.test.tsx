import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setDesktopWindowHidden } from '@/utils/client/pageVisibility';

import { useClientDataSWR } from './index';

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => undefined,
}));

const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

describe('useClientDataSWR visibility', () => {
  afterEach(() => {
    setDesktopWindowHidden(false);
  });

  it('should skip polling ticks while the desktop window is hidden and resume once shown', async () => {
    const fetcher = vi.fn(async () => 'value');
    renderHook(() => useClientDataSWR('visibility-poll', fetcher, { refreshInterval: 40 }));

    await wait(10);
    expect(fetcher).toHaveBeenCalledTimes(1);

    setDesktopWindowHidden(true);
    await wait(250);
    expect(fetcher).toHaveBeenCalledTimes(1);

    setDesktopWindowHidden(false);
    await wait(120);
    expect(fetcher.mock.calls.length).toBeGreaterThan(1);
  });
});
