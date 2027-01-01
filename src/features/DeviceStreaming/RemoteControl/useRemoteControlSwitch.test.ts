import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RemoteControlStatus } from '@/services/electron/streaming';

import { useRemoteControlSwitch } from './useRemoteControlSwitch';

const service = vi.hoisted(() => ({
  disableRemoteControl: vi.fn(),
  enableRemoteControl: vi.fn(),
  getRemoteControlStatus: vi.fn(),
}));
vi.mock('@/services/electron/streaming', () => ({ electronStreamingService: service }));

const ask = vi.hoisted(() => vi.fn());
vi.mock('./TurnOnDialog', () => ({ askToTurnOnRemoteControl: ask }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const status = (overrides: Partial<RemoteControlStatus> = {}): RemoteControlStatus => ({
  admin: true,
  connected: false,
  startsWithoutPrompt: false,
  state: 'missing',
  supported: true,
  ...overrides,
});

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(SWRConfig, { value: { dedupingInterval: 0, provider: () => new Map() } }, children);

const loaded = async (labEnabled = true) => {
  const hook = renderHook(() => useRemoteControlSwitch(labEnabled), { wrapper });
  await waitFor(() => expect(service.getRemoteControlStatus).toHaveBeenCalled());
  await act(async () => {});
  return hook;
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useRemoteControlSwitch', () => {
  it('is absent where remote control is not supported', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status({ supported: false }));
    const { result } = await loaded();

    expect(result.current.visible).toBe(false);
  });

  it('is off until turned on, and explains before Windows asks', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status());
    ask.mockResolvedValue(false);
    const { result } = await loaded();

    expect(result.current.visible).toBe(true);
    expect(result.current.on).toBe(false);
    await act(() => result.current.turnOn());

    expect(ask).toHaveBeenCalledWith(true);
    // Cancel in the dialog: nothing is installed.
    expect(service.enableRemoteControl).not.toHaveBeenCalled();
  });

  it('tells a person who is not an administrator that a password comes next', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status({ admin: false }));
    ask.mockResolvedValue(false);
    const { result } = await loaded();
    await act(() => result.current.turnOn());

    expect(ask).toHaveBeenCalledWith(false);
  });

  it('stays off with a way to try again when Windows was told No', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status());
    service.enableRemoteControl.mockResolvedValue({ ok: false, reason: 'denied' });
    ask.mockResolvedValue(true);
    const { result } = await loaded();
    await act(() => result.current.turnOn());

    expect(result.current.denied).toBe(true);
    expect(result.current.on).toBe(false);

    service.enableRemoteControl.mockResolvedValue({ ok: true });
    service.getRemoteControlStatus.mockResolvedValue(status({ state: 'running' }));
    await act(() => result.current.turnOn());

    await waitFor(() => expect(result.current.on).toBe(true));
    expect(result.current.denied).toBe(false);
  });

  it('confirms the service runs once on, and turns off without asking', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status({ state: 'running' }));
    service.disableRemoteControl.mockResolvedValue({ state: 'stopped' });
    const { result } = await loaded();

    expect(result.current.statusKey).toBe('streaming.remoteControl.running');
    service.getRemoteControlStatus.mockResolvedValue(status({ state: 'stopped' }));
    await act(() => result.current.turnOff());

    expect(service.disableRemoteControl).toHaveBeenCalledOnce();
    expect(ask).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.on).toBe(false));
  });

  it('turns a service that was turned off for this account back on without the dialog', async () => {
    service.getRemoteControlStatus.mockResolvedValue(
      status({ startsWithoutPrompt: true, state: 'stopped' }),
    );
    service.enableRemoteControl.mockResolvedValue({ ok: true });
    const { result } = await loaded();
    await act(() => result.current.turnOn());

    expect(ask).not.toHaveBeenCalled();
    expect(service.enableRemoteControl).toHaveBeenCalledOnce();
  });

  it('asks before installing again for another account, even from off', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status({ state: 'stopped' }));
    ask.mockResolvedValue(false);
    const { result } = await loaded();
    await act(() => result.current.turnOn());

    expect(ask).toHaveBeenCalled();
  });

  it('says why it does not work for this account while on', async () => {
    service.getRemoteControlStatus.mockResolvedValue(
      status({ issue: 'otherAccount', state: 'running' }),
    );
    const { result } = await loaded();

    expect(result.current.statusKey).toBe('streaming.remoteControl.issue.otherAccount');
    expect(result.current.issue).toBe('otherAccount');
  });

  it('stays where remote control is installed with the lab off, so it can be turned off', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status({ state: 'running' }));
    const { result } = await loaded(false);

    expect(result.current.visible).toBe(true);
  });

  it('is absent with the lab off where it was never turned on', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status());
    const { result } = await loaded(false);

    expect(result.current.visible).toBe(false);
  });
});
