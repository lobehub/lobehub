<<<<<<< HEAD
import { confirmModal, toast } from '@lobehub/ui';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { deviceService } from '@/services/device';
import { electronStreamingService } from '@/services/electron/streaming';
=======
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
>>>>>>> origin/main

import type { ViewerSnapshot } from './client/ViewerClient';
import StageOverlay from './StageOverlay';

<<<<<<< HEAD
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  confirmModal: vi.fn(),
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

=======
>>>>>>> origin/main
const ended = {
  connection: 'ended',
  endReason: 'peer_closed',
  hasPicture: false,
} as ViewerSnapshot;

<<<<<<< HEAD
const endedBy = (endReason: string) => ({ ...ended, endReason }) as ViewerSnapshot;

const confirmLast = async () => {
  const options = vi.mocked(confirmModal).mock.calls.at(-1)?.[0];
  await act(async () => {
    await options?.onOk?.();
  });
};

describe('StageOverlay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(confirmModal).mockClear();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.info).mockClear();
  });

=======
describe('StageOverlay', () => {
>>>>>>> origin/main
  it('leaves closing an ended session to its host, which may be a Portal in the app window', () => {
    const onClose = vi.fn();
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    render(
      <StageOverlay closeLabel={'Close'} deviceName={'Mac'} snapshot={ended} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
<<<<<<< HEAD
  });

  it('offers to restart LobeHub or open Local Network settings when this Mac is blocked', async () => {
    const openSettings = vi
      .spyOn(electronStreamingService, 'openLocalNetworkSettings')
      .mockResolvedValue(undefined);
    const restart = vi.spyOn(electronStreamingService, 'restartApp').mockResolvedValue(undefined);
    render(
      <StageOverlay
        closeLabel={'Close'}
        deviceId={'mac-1'}
        deviceName={'Studio'}
        snapshot={endedBy('local_network_denied')}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'streaming.localNetwork.openSettings' }));
    expect(openSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'streaming.localNetwork.restart' }));
    expect(restart).not.toHaveBeenCalled();
    await confirmLast();
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('restarts LobeHub on the streamed Mac when that Mac is blocked', async () => {
    const restartPeer = vi
      .spyOn(deviceService, 'restartApp')
      .mockResolvedValue({ status: 'ok' } as never);
    render(
      <StageOverlay
        closeLabel={'Close'}
        deviceId={'mac-1'}
        deviceName={'Studio'}
        snapshot={endedBy('peer_local_network_denied')}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'streaming.localNetwork.restartPeer' }));
    expect(restartPeer).not.toHaveBeenCalled();
    await confirmLast();
    expect(restartPeer).toHaveBeenCalledWith({ deviceId: 'mac-1' });
    expect(toast.success).toHaveBeenCalledWith('streaming.localNetwork.restartPeerSent');
  });

  it('tells the viewer to restart by hand when the streamed Mac is too old to restart remotely', async () => {
    vi.spyOn(deviceService, 'restartApp').mockResolvedValue({
      message: 'Unknown device RPC method: restartApp',
      status: 'unsupported',
    } as never);
    render(
      <StageOverlay
        closeLabel={'Close'}
        deviceId={'mac-1'}
        deviceName={'Studio'}
        snapshot={endedBy('peer_local_network_denied')}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'streaming.localNetwork.restartPeer' }));
    await confirmLast();
    expect(toast.info).toHaveBeenCalledWith('streaming.localNetwork.restartPeerUnsupported');
  });

  it('offers no remote restart when it does not know which device it streamed', () => {
    render(
      <StageOverlay
        closeLabel={'Close'}
        deviceName={'Studio'}
        snapshot={endedBy('peer_local_network_denied')}
        onClose={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'streaming.localNetwork.restartPeer' }),
    ).not.toBeInTheDocument();
=======
    close.mockRestore();
>>>>>>> origin/main
  });
});
