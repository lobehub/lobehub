import { LoroAwareness } from '@lobehub/editor/loro';
import { LoroDoc } from 'loro-crdt';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PageCollabProvider } from './provider';

// The mux only notices a dead socket after missed heartbeats (minutes); the browser
// says it lost the network at once.

const b64 = (bytes: Uint8Array) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const ROOM = (() => {
  const doc = new LoroDoc();
  doc.getText('t').insert(0, 'room');
  doc.commit();
  return doc.export({ mode: 'snapshot' });
})();

const synced = {
  access: 'edit',
  awareness: [],
  bootstrap: false,
  bootstrapped: true,
  crdt: 'loro',
  documentId: 'doc_1',
  epoch: 'e1',
  reset: false,
  type: 'doc_synced',
  update: b64(ROOM),
};

const providers: PageCollabProvider[] = [];

const open = () => {
  const sent: any[] = [];
  let handler: any;
  const mux = {
    openDocument: vi.fn((_id: string, h: any) => {
      handler = h;
      return {
        close: vi.fn(),
        isReady: () => true,
        send: (message: any) => {
          sent.push(message);
          return true;
        },
      };
    }),
    status: 'connected',
  };
  const onStatus = vi.fn();
  const doc = new LoroDoc();
  const provider = new PageCollabProvider(
    'doc_1',
    doc,
    new LoroAwareness(doc.peerIdStr),
    mux as any,
    { onStatus },
  );
  providers.push(provider);
  provider.connect();
  handler.onReady();
  handler.onMessage(synced);
  return { deliver: (message: any) => handler.onMessage(message), mux, onStatus, provider, sent };
};

const subscribes = (sent: any[]) => sent.filter((m) => m.type === 'doc_subscribe').length;

afterEach(() => {
  for (const provider of providers.splice(0)) provider.destroy();
});

describe('PageCollabProvider when the browser goes offline', () => {
  it('reports the page offline as soon as the browser loses the network', () => {
    const { onStatus } = open();
    expect(onStatus).toHaveBeenLastCalledWith('synced');

    window.dispatchEvent(new Event('offline'));

    expect(onStatus).toHaveBeenLastCalledWith('offline');
  });

  it('rejoins over a socket that stayed up once the browser is back online', () => {
    const { deliver, onStatus, sent } = open();
    window.dispatchEvent(new Event('offline'));

    window.dispatchEvent(new Event('online'));
    expect(subscribes(sent)).toBe(2);

    deliver({ ...synced, update: b64(new Uint8Array()) });
    expect(onStatus).toHaveBeenLastCalledWith('synced');
  });

  it('leaves the rejoin to the mux when the socket dropped', () => {
    const { mux, sent } = open();
    window.dispatchEvent(new Event('offline'));
    mux.status = 'connecting';

    window.dispatchEvent(new Event('online'));

    expect(subscribes(sent)).toBe(1);
  });

  it('does not rejoin on online when it never went offline', () => {
    const { sent } = open();

    window.dispatchEvent(new Event('online'));

    expect(subscribes(sent)).toBe(1);
  });

  it('stops listening once destroyed', () => {
    const { onStatus, provider } = open();
    provider.destroy();
    onStatus.mockClear();

    window.dispatchEvent(new Event('offline'));

    expect(onStatus).not.toHaveBeenCalled();
  });
});
