import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostCommand, HostEvent } from '../../host/hostCommands';
import { LocalSessions } from '../localSessions';
import type { HostHandle } from '../sessionManager';

class FakeHost implements HostHandle {
  readonly commands: HostCommand[] = [];
  private listener?: (event: HostEvent) => void;
  kill() {}
  onEvent(listener: (event: HostEvent) => void) {
    this.listener = listener;
  }
  send(command: HostCommand) {
    this.commands.push(command);
  }
  emit(event: HostEvent) {
    this.listener?.(event);
  }
}

describe('LocalSessions', () => {
  let host: FakeHost;
  let sessions: LocalSessions;

  beforeEach(() => {
    vi.useFakeTimers();
    host = new FakeHost();
    sessions = new LocalSessions({ createHost: () => host });
  });

  afterEach(() => vi.useRealTimers());

  it('runs publisher and viewer in one host once the page is attached', () => {
    const { start } = sessions.open();
    expect(host.commands).toEqual([]);
    start();
    expect(host.commands).toEqual([{ type: 'start-loopback' }]);
  });

  it('stops the host once when closed', () => {
    const { sessionId } = sessions.open();
    sessions.close(sessionId, 'viewer_closed');
    sessions.close(sessionId, 'viewer_closed');
    expect(host.commands).toEqual([{ reason: 'viewer_closed', type: 'stop' }]);
  });

  it('ignores the sessions of other devices', () => {
    sessions.open();
    sessions.close('remote-session', 'viewer_closed');
    expect(host.commands).toEqual([]);
  });

  it('gives up when the two ends never connect', () => {
    sessions.open();
    vi.advanceTimersByTime(30_000);
    expect(host.commands).toEqual([{ reason: 'connect_timeout', type: 'stop' }]);
  });

  it('keeps a connected session past the timeout and ends it when the connection fails', () => {
    sessions.open();
    host.emit({ state: 'connected', type: 'peer-state' });
    vi.advanceTimersByTime(60_000);
    expect(host.commands).toEqual([]);
    host.emit({ state: 'failed', type: 'peer-state' });
    expect(host.commands).toEqual([{ reason: 'connection_failed', type: 'stop' }]);
  });

  it('forgets a host that exited by itself', () => {
    const { sessionId } = sessions.open();
    host.emit({ code: 1, type: 'exited' });
    sessions.close(sessionId, 'viewer_closed');
    vi.advanceTimersByTime(30_000);
    expect(host.commands).toEqual([]);
  });
});
