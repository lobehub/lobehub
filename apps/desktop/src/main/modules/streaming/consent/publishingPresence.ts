/** A session in which this Mac is being streamed, once the viewer has connected. */
export interface PublishingSessionInfo {
  /** What someone else watching on a grant may do; absent for the owner's own devices. */
  guest?: 'control' | 'view';
  id: string;
  /** What is streamed; undefined while the viewer is still choosing. */
  source?: { kind: 'display' } | { kind: 'android' | 'simulator' | 'window'; name: string };
  startedAt: number;
  viewerName: string;
}

export type PresenceMenuItem =
  | { enabled: false; label: string; type: 'info' }
  | { label: string; onClick: () => void; type: 'action' }
  | { type: 'separator' };

/** The menubar item shown only while streaming. */
export interface PresenceTray {
  destroy: () => void;
  setMenu: (items: PresenceMenuItem[]) => void;
  setTitle: (title: string) => void;
}

export interface PresenceLabels {
  disconnect: (viewerName: string) => string;
  display: string;
  /** A guest's name with what it may do, e.g. "Mia (view only)" */
  guest: (viewerName: string, access: 'control' | 'view') => string;
  /** e.g. "Streaming" */
  title: string;
  viewing: (viewerName: string, source: string | undefined, minutes: number) => string;
}

/** The menu refreshes this often so the session durations stay current. */
const REFRESH_MS = 30_000;

/**
 * Makes being streamed impossible to miss and easy to end: a menubar item listing each viewer,
 * what it sees and for how long, with a disconnect action; and keeps the Mac awake meanwhile.
 * Both exist only while at least one session is connected.
 */
export class PublishingPresence {
  private tray?: PresenceTray;
  private powerBlockId?: number;
  private timer?: ReturnType<typeof setInterval>;
  private sessions: PublishingSessionInfo[] = [];

  constructor(
    private readonly deps: {
      createTray: () => PresenceTray;
      labels: PresenceLabels;
      now?: () => number;
      onDisconnect: (sessionId: string) => void;
      power: { start: () => number; stop: (id: number) => void };
    },
  ) {}

  update(sessions: PublishingSessionInfo[]) {
    this.sessions = sessions;
    if (sessions.length === 0) {
      this.clear();
      return;
    }
    if (!this.tray) {
      this.tray = this.deps.createTray();
      this.tray.setTitle(this.deps.labels.title);
      this.powerBlockId = this.deps.power.start();
      this.timer = setInterval(() => this.render(), REFRESH_MS);
    }
    this.render();
  }

  private render() {
    const { labels } = this.deps;
    const now = (this.deps.now ?? Date.now)();
    const items: PresenceMenuItem[] = [];
    for (const session of this.sessions) {
      if (items.length > 0) items.push({ type: 'separator' });
      const source = session.source?.kind === 'display' ? labels.display : session.source?.name;
      const minutes = Math.max(0, Math.floor((now - session.startedAt) / 60_000));
      const viewer = session.guest
        ? labels.guest(session.viewerName, session.guest)
        : session.viewerName;
      items.push(
        {
          enabled: false,
          label: labels.viewing(viewer, source, minutes),
          type: 'info',
        },
        {
          label: labels.disconnect(session.viewerName),
          onClick: () => this.deps.onDisconnect(session.id),
          type: 'action',
        },
      );
    }
    this.tray?.setMenu(items);
  }

  private clear() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.tray?.destroy();
    this.tray = undefined;
    if (this.powerBlockId !== undefined) this.deps.power.stop(this.powerBlockId);
    this.powerBlockId = undefined;
  }
}
