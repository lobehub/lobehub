import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useEnvironmentPick } from './useEnvironmentPick';

const mocks = vi.hoisted(() => ({
  clear: vi.fn(),
  select: vi.fn(),
  success: vi.fn(),
}));

vi.mock('@lobehub/ui', () => ({ toast: { success: mocks.success } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { name?: string }) => (params?.name ? `${key}:${params.name}` : key),
  }),
}));
vi.mock('@/store/device', () => ({ useDeviceList: () => ({ data: [], isConfirmed: true }) }));
vi.mock('@/features/ChatInput/hooks/useSelectExecutionTarget', () => ({
  useClearExecutionTargetOverride: () => mocks.clear,
  useSelectExecutionTarget: () => mocks.select,
}));

const undo = () => mocks.success.mock.lastCall?.[0].actions?.[0].onClick;

describe('useEnvironmentPick', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clear.mockResolvedValue(true);
    mocks.select.mockResolvedValue(true);
    mocks.success.mockReturnValue({ close: vi.fn() });
  });

  it('writes nothing until something is picked', () => {
    renderHook(() => useEnvironmentPick('agent', 'workspace', { target: 'sandbox' }));
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it('names a machine that was just created, not its id', async () => {
    const { result } = renderHook(() =>
      useEnvironmentPick('agent', 'workspace', { target: 'sandbox' }),
    );
    await act(() =>
      result.current({ deviceId: '314e890e', deviceName: 'Live2D', target: 'device' }),
    );

    expect(mocks.select).toHaveBeenLastCalledWith('device', '314e890e');
    expect(mocks.success.mock.lastCall?.[0].title).toBe('settingAgent.envPage.saved:Live2D');
  });

  it('undoes a pick back to the previous device', async () => {
    const { result } = renderHook(() =>
      useEnvironmentPick('agent', 'workspace', { deviceId: 'old', target: 'device' }),
    );
    await act(() => result.current({ deviceId: 'new', target: 'device' }));
    expect(mocks.select).toHaveBeenLastCalledWith('device', 'new');

    await act(async () => undo()());
    expect(mocks.select).toHaveBeenLastCalledWith('device', 'old');
  });

  it('undoes an own pick by following the workspace default again', async () => {
    const { result } = renderHook(() => useEnvironmentPick('agent', 'self', 'follow'));
    await act(() => result.current({ target: 'sandbox' }));
    await act(async () => undo()());
    expect(mocks.clear).toHaveBeenCalledOnce();
  });

  it('undoes through the latest writer, so later edits are not rolled back', async () => {
    const { rerender, result } = renderHook(() =>
      useEnvironmentPick('agent', 'workspace', { target: 'sandbox' }),
    );
    await act(() => result.current({ deviceId: 'new', target: 'device' }));

    const latest = vi.fn().mockResolvedValue(true);
    const stale = mocks.select;
    mocks.select = latest;
    rerender();
    await act(async () => undo()());

    expect(latest).toHaveBeenCalledWith('sandbox', undefined);
    expect(stale).toHaveBeenCalledTimes(1);
    mocks.select = stale;
  });

  it('claims nothing when the save was refused, and offers no undo without a previous pick', async () => {
    mocks.select.mockResolvedValueOnce(false);
    const { result } = renderHook(() => useEnvironmentPick('agent', undefined, { target: 'none' }));
    await act(() => result.current({ target: 'sandbox' }));
    expect(mocks.success).not.toHaveBeenCalled();

    await act(() => result.current({ target: 'sandbox' }));
    expect(undo()).toBeUndefined();
  });
});
