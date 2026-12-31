import { confirmModal, toast } from '@lobehub/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { deviceService } from '@/services/device';
import { electronStreamingService } from '@/services/electron/streaming';

import type { ViewerSnapshot } from './client/ViewerClient';
import StageOverlay from './StageOverlay';

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  confirmModal: vi.fn(),
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

const ended = {
  connection: 'ended',
  endReason: 'peer_closed',
  hasPicture: false,
} as ViewerSnapshot;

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

  it('leaves closing an ended session to its host, which may be a Portal in the app window', () => {
    const onClose = vi.fn();
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    render(
      <StageOverlay
        closeLabel={'Close'}
        deviceName={'Mac'}
        snapshot={ended}
        onClose={onClose}
        onReopenSource={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it('says it waits for the person at the PC while remote control is being turned on', () => {
    render(
      <StageOverlay
        closeLabel={'Close'}
        deviceName={'PC'}
        snapshot={
          {
            connection: 'connecting',
            hasPicture: false,
            waiting: 'remote_control_asking',
          } as ViewerSnapshot
        }
        onClose={vi.fn()}
        onReopenSource={vi.fn()}
      />,
    );
    expect(screen.getByText('streaming.status.remoteControlAsking')).toBeTruthy();
  });

  it('shows the code a session ended with, also one it has no words for', () => {
    const { rerender } = render(
      <StageOverlay
        closeLabel={'Close'}
        deviceName={'PC'}
        snapshot={{ ...endedBy('remote_control_off'), endCode: 'remote_control_off' }}
        onClose={vi.fn()}
        onReopenSource={vi.fn()}
      />,
    );
    expect(screen.getByText('streaming.ended.code')).toBeTruthy();
    expect(screen.getByText('remote_control_off')).toBeTruthy();
    rerender(
      <StageOverlay
        closeLabel={'Close'}
        deviceName={'PC'}
        snapshot={{ ...endedBy('unknown'), endCode: 'something_new' }}
        onClose={vi.fn()}
        onReopenSource={vi.fn()}
      />,
    );
    expect(screen.getByText('something_new')).toBeTruthy();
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
        onReopenSource={vi.fn()}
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
        onReopenSource={vi.fn()}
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
        onReopenSource={vi.fn()}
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
        onReopenSource={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'streaming.localNetwork.restartPeer' }),
    ).not.toBeInTheDocument();
  });

  describe('access to the desktop', () => {
    const connected = {
      connection: 'connected',
      consentPending: false,
      hasPicture: false,
      sources: { display: { available: true }, simulators: [], type: 'sources' },
    } as unknown as ViewerSnapshot;
    const renderOverlay = (snapshot: Partial<ViewerSnapshot>) => {
      const onReopenSource = vi.fn();
      render(
        <StageOverlay
          closeLabel={'Close'}
          deviceName={'Studio'}
          snapshot={{ ...connected, ...snapshot }}
          onClose={vi.fn()}
          onReopenSource={onReopenSource}
        />,
      );
      return onReopenSource;
    };

    it('says what to click on the Mac while it is asked', () => {
      renderOverlay({ consentPending: true, selected: 'display' });
      expect(screen.getByText('streaming.access.consent.title')).toBeInTheDocument();
      expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
        'streaming.access.consent.stepFind',
        'streaming.access.consent.stepAllow',
      ]);
    });

    it('sends the request again after it was refused or ran out', () => {
      const onReopenSource = renderOverlay({ error: { code: 'consent_denied', message: '' } });
      expect(screen.queryByText('streaming.error.consent_denied')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'streaming.access.denied.retry' }));
      expect(onReopenSource).toHaveBeenCalledWith('display');
    });

    it('keeps showing the source still streaming when the desktop is refused', () => {
      renderOverlay({
        error: { code: 'consent_denied', message: '' },
        hasPicture: true,
        selected: 'A',
        streaming: 'A',
      });
      expect(screen.getByText('streaming.error.consent_denied')).toBeInTheDocument();
      expect(screen.queryByText('streaming.access.denied.title')).not.toBeInTheDocument();
    });

    it('walks through Screen Recording and retries', () => {
      const onReopenSource = renderOverlay({
        error: { code: 'screen_recording_denied', message: '' },
      });
      expect(screen.getAllByRole('listitem')).toHaveLength(3);
      fireEvent.click(screen.getByRole('button', { name: 'streaming.access.retry' }));
      expect(onReopenSource).toHaveBeenCalledWith('display');
    });

    it('reopens the desktop or window that is view only, and offers nothing for a Simulator', () => {
      const error = { code: 'input_unavailable', message: '' } as const;
      const onReopenSource = renderOverlay({
        error,
        hasPicture: true,
        selected: 'window:42',
        streaming: 'window:42',
      });
      fireEvent.click(screen.getByRole('button', { name: 'streaming.access.retry' }));
      expect(onReopenSource).toHaveBeenCalledWith('window:42');

      // Its window closed and the Mac fell back to the desktop: asking for it again would end both.
      cleanup();
      const onReopenFallback = renderOverlay({
        error,
        hasPicture: true,
        selected: 'window:42',
        streaming: 'display',
      });
      fireEvent.click(screen.getByRole('button', { name: 'streaming.access.retry' }));
      expect(onReopenFallback).toHaveBeenCalledWith('display');

      cleanup();
      renderOverlay({ error, hasPicture: true, selected: 'A', streaming: 'A' });
      expect(screen.queryByRole('button', { name: 'streaming.access.retry' })).toBeNull();
    });
  });
});
