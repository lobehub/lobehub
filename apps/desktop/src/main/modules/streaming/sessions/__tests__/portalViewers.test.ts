import type { MessagePortMain } from 'electron';
import { describe, expect, it } from 'vitest';

import { PortalViewers } from '../portalViewers';

class FakeContents {
  readonly id: number;
  readonly posted: Array<{ channel: string; ports: unknown[] }> = [];
  private destroyedListener?: () => void;
  constructor(id: number) {
    this.id = id;
  }
  postMessage(channel: string, _message: unknown, ports: unknown[]) {
    this.posted.push({ channel, ports });
  }
  once(_event: 'destroyed', listener: () => void) {
    this.destroyedListener = listener;
  }
  destroy() {
    this.destroyedListener?.();
  }
}

const setup = () => {
  const opened: (string | undefined)[] = [];
  const closed: string[] = [];
  const attached: unknown[][] = [];
  let next = 0;
  const viewers = new PortalViewers({
    closeSession: (sessionId) => closed.push(sessionId),
    createChannel: () => ({
      port1: `host-end-${next}` as unknown as MessagePortMain,
      port2: `page-end-${next}` as unknown as MessagePortMain,
    }),
    openSession: (deviceId) => {
      next++;
      const sessionId = `s${next}`;
      opened.push(deviceId);
      return { host: { send: (_command, ports) => attached.push(ports ?? []) }, sessionId };
    },
  });
  return { attached, closed, opened, viewers };
};

describe('PortalViewers', () => {
  it('joins the calling page to a new session over a fresh port', () => {
    const { attached, viewers } = setup();
    const page = new FakeContents(7);
    const { sessionId } = viewers.open(page, 'mac-2');
    expect(sessionId).toBe('s1');
    expect(attached).toEqual([['host-end-1']]);
    expect(page.posted).toEqual([{ channel: 'streamViewerPort', ports: ['page-end-1'] }]);
  });

  it('starts a session of this Mac only after the host holds its port', () => {
    const steps: string[] = [];
    const viewers = new PortalViewers({
      closeSession: () => {},
      createChannel: () => ({
        port1: {} as unknown as MessagePortMain,
        port2: {} as unknown as MessagePortMain,
      }),
      openSession: (deviceId) => {
        steps.push(`open ${deviceId}`);
        return {
          host: { send: (command) => steps.push(command.type) },
          sessionId: 'local',
          start: () => steps.push('start'),
        };
      },
    });
    viewers.open(new FakeContents(7), undefined);
    expect(steps).toEqual(['open undefined', 'attach-viewer', 'start']);
  });

  it("ends the page's previous session when it opens another", () => {
    const { closed, viewers } = setup();
    const page = new FakeContents(7);
    viewers.open(page, 'mac-2');
    viewers.open(page, 'mac-2');
    expect(closed).toEqual(['s1']);
  });

  it('closes a session only for the page that owns it', () => {
    const { closed, viewers } = setup();
    const page = new FakeContents(7);
    viewers.open(page, 'mac-2');
    viewers.close(new FakeContents(8), 's1');
    expect(closed).toEqual([]);
    viewers.close(page, 's1');
    expect(closed).toEqual(['s1']);
    viewers.close(page, 's1');
    expect(closed).toEqual(['s1']);
  });

  it('ends the session when its page goes away', () => {
    const { closed, viewers } = setup();
    const page = new FakeContents(7);
    viewers.open(page, 'mac-2');
    page.destroy();
    expect(closed).toEqual(['s1']);
  });
});
