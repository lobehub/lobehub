/** A session in which this Mac is being streamed, once the viewer has connected. */
export interface PublishingSessionInfo {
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
      /**
       * Settles once `labels` can be read. The native helper reports sessions it kept across a
       * relaunch as soon as it connects, which can be before the main-process i18n is ready.
       */
      whenLabelsReady?: () => Promise<unknown>;
    },
  ) {}

  update(sessions: PublishingSessionInfo[]) {
    this.sessions = sessions;
    const { whenLabelsReady } = this.deps;
    if (!whenLabelsReady) {
      this.apply();
      return;
    }
    // Applies the latest sessions, whichever update scheduled it.
    void whenLabelsReady().then(() => this.apply());
  }

  private apply() {
    const { sessions } = this;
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
      items.push(
        {
          enabled: false,
          label: labels.viewing(session.viewerName, source, minutes),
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
