import { randomUUID } from 'node:crypto';

import { CONNECT_TIMEOUT_MS, type HostHandle } from './sessionManager';

interface LocalSession {
  connectTimer: NodeJS.Timeout;
  host: HostHandle;
}

/**
 * Sessions showing this Mac's own Simulators: one host process publishes and views over localhost,
 * so they need neither Device Gateway nor a sign-in, and nothing leaves the machine.
 */
export class LocalSessions {
  private readonly sessions = new Map<string, LocalSession>();

  constructor(private readonly deps: { createHost: () => HostHandle }) {}

  /** The host takes `start` once it holds the page's port. */
  open() {
    const host = this.deps.createHost();
    const sessionId = randomUUID();
    const connectTimer = setTimeout(
      () => this.close(sessionId, 'connect_timeout'),
      CONNECT_TIMEOUT_MS,
    );
    this.sessions.set(sessionId, { connectTimer, host });
    host.onEvent((event) => {
      if (event.type === 'exited') this.forget(sessionId);
      else if (event.type === 'peer-state' && event.state === 'connected')
        clearTimeout(connectTimer);
      else if (event.type === 'peer-state' && event.state === 'failed')
        this.close(sessionId, 'connection_failed');
    });
    return { host, sessionId, start: () => host.send({ type: 'start-loopback' }) };
  }

  close(sessionId: string, reason: string) {
    this.forget(sessionId)?.host.send({ reason, type: 'stop' });
  }

  private forget(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    clearTimeout(session.connectTimer);
    this.sessions.delete(sessionId);
    return session;
  }
}
