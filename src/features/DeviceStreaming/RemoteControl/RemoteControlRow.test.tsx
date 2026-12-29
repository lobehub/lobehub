import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RemoteControlStatus } from '@/services/electron/streaming';

import RemoteControlRow from './RemoteControlRow';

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
  state: 'missing',
  supported: true,
  ...overrides,
});

const renderRow = () =>
  render(
    <SWRConfig value={{ dedupingInterval: 0, provider: () => new Map() }}>
      <RemoteControlRow />
    </SWRConfig>,
  );

const toggle = () => fireEvent.click(screen.getByRole('switch'));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('RemoteControlRow', () => {
  it('shows nothing where remote control is not supported', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status({ supported: false }));
    const { container } = renderRow();

    await waitFor(() => expect(service.getRemoteControlStatus).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('is off until turned on, and explains before Windows asks', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status());
    ask.mockResolvedValue(false);
    renderRow();

    const toggleSwitch = await screen.findByRole('switch');
    expect(toggleSwitch).toHaveAttribute('aria-checked', 'false');
    await act(async () => toggle());

    expect(ask).toHaveBeenCalledWith(true);
    // Cancel in the dialog: nothing is installed.
    expect(service.enableRemoteControl).not.toHaveBeenCalled();
  });

  it('tells a person who is not an administrator that a password comes next', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status({ admin: false }));
    ask.mockResolvedValue(false);
    renderRow();
    await screen.findByRole('switch');
    await act(async () => toggle());

    expect(ask).toHaveBeenCalledWith(false);
  });

  it('stays off with a way to try again when Windows was told No', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status());
    service.enableRemoteControl.mockResolvedValue({ ok: false, reason: 'denied' });
    ask.mockResolvedValue(true);
    renderRow();
    await screen.findByRole('switch');
    await act(async () => toggle());

    expect(await screen.findByText('streaming.remoteControl.denied')).toBeInTheDocument();
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');

    service.enableRemoteControl.mockResolvedValue({ ok: true });
    service.getRemoteControlStatus.mockResolvedValue(status({ state: 'running' }));
    await act(async () => fireEvent.click(screen.getByText('streaming.remoteControl.retry')));

    await waitFor(() => expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true'));
    expect(screen.queryByText('streaming.remoteControl.denied')).not.toBeInTheDocument();
  });

  it('shows the service running once on, and turns off without asking', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status({ state: 'running' }));
    service.disableRemoteControl.mockResolvedValue({ state: 'stopped' });
    renderRow();

    expect(await screen.findByText('streaming.remoteControl.running')).toBeInTheDocument();
    service.getRemoteControlStatus.mockResolvedValue(status({ state: 'stopped' }));
    await act(async () => toggle());

    expect(service.disableRemoteControl).toHaveBeenCalledOnce();
    expect(ask).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false'),
    );
  });

  it('turns a service that was turned off back on without the dialog', async () => {
    service.getRemoteControlStatus.mockResolvedValue(status({ state: 'stopped' }));
    service.enableRemoteControl.mockResolvedValue({ ok: true });
    renderRow();
    await screen.findByRole('switch');
    await act(async () => toggle());

    expect(ask).not.toHaveBeenCalled();
    expect(service.enableRemoteControl).toHaveBeenCalledOnce();
  });
});
