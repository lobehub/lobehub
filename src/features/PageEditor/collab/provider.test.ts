import { LoroAwareness } from '@lobehub/editor/loro';
import { LoroDoc } from 'loro-crdt';
import { describe, expect, it, vi } from 'vitest';

import { PageCollabProvider } from './provider';

const b64 = (bytes: Uint8Array) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const fromB64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

const createMux = () => {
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
  };
  return {
    deliver: (message: any) => handler.onMessage(message),
    mux,
    ready: () => handler.onReady(),
    sent,
  };
};

const roomWith = (text: string) => {
  const doc = new LoroDoc();
  doc.getText('t').insert(0, text);
  doc.commit();
  return doc;
};

// One room for the whole file: a doc built per call would be another peer's history.
const ROOM = roomWith('room').export({ mode: 'snapshot' });

const synced = (overrides: Record<string, unknown> = {}) => ({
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
  ...overrides,
});

const open = (events: Record<string, unknown> = {}) => {
  const harness = createMux();
  const doc = new LoroDoc();
  const awareness = new LoroAwareness(doc.peerIdStr);
  const provider = new PageCollabProvider('doc_1', doc, awareness, harness.mux as any, events);
  return { ...harness, awareness, doc, provider };
};

const edit = (doc: LoroDoc, text: string, provider: PageCollabProvider) => {
  // The Loro plugin sends every local commit through the provider.
  const stop = doc.subscribeLocalUpdates((update) => provider.sendUpdate(update));
  doc.getText('t').insert(0, text);
  doc.commit();
  stop();
};

describe('PageCollabProvider on a Loro room', () => {
  it('joins the Loro room with its version and imports the room state', () => {
    const { deliver, doc, provider, ready, sent } = open();
    const onSync = vi.fn();
    provider.on('sync', onSync);

    provider.connect();
    ready();
    deliver(synced());

    expect(sent[0]).toMatchObject({ crdt: 'loro', documentId: 'doc_1', type: 'doc_subscribe' });
    expect(sent[0].stateVector).toBeUndefined();
    expect(sent[0].version).toBe(b64(new LoroDoc().oplogVersion().encode()));
    expect(doc.getText('t').toString()).toBe('room');
    expect(onSync).toHaveBeenCalledWith(true);
  });

  it('rejoins at the version it holds, under the epoch it last saw', () => {
    const { deliver, doc, provider, ready, sent } = open();
    provider.connect();
    ready();
    deliver(synced());

    ready();

    expect(sent.at(-1)).toMatchObject({ crdt: 'loro', epoch: 'e1', type: 'doc_subscribe' });
    expect(sent.at(-1).version).toBe(b64(doc.oplogVersion().encode()));
  });

  it('hands remote updates to the binding once it listens, and imports them before', () => {
    const { deliver, doc, provider, ready } = open();
    provider.connect();
    ready();
    deliver(synced());

    const room = LoroDoc.fromSnapshot(ROOM);
    const base = room.oplogVersion();
    room.getText('t').insert(4, '!');
    room.commit();
    const update = room.export({ from: base, mode: 'update' });

    const onUpdate = vi.fn((bytes: Uint8Array) => doc.import(bytes));
    provider.on('update', onUpdate);
    deliver({ documentId: 'doc_1', type: 'doc_update', update: b64(update) });

    expect(onUpdate).toHaveBeenCalledOnce();
    expect(doc.getText('t').toString()).toBe('room!');
  });

  it('waits for the server to fill a room nobody seeded before syncing', () => {
    const { deliver, provider, ready } = open();
    const onSync = vi.fn();
    provider.on('sync', onSync);

    provider.connect();
    ready();
    deliver(
      synced({ bootstrapped: false, update: b64(new LoroDoc().export({ mode: 'snapshot' })) }),
    );
    expect(onSync).not.toHaveBeenCalled();

    deliver({
      documentId: 'doc_1',
      type: 'doc_update',
      update: b64(roomWith('x').export({ mode: 'update' })),
    });
    expect(onSync).toHaveBeenCalledWith(true);
  });

  it('sends local edits and tracks them until acked', () => {
    const { deliver, doc, provider, ready, sent } = open({ onPendingChange: vi.fn() });
    const onLocalEdit = vi.fn();
    (provider as any).events.onLocalEdit = onLocalEdit;

    provider.connect();
    ready();
    deliver(synced());
    edit(doc, 'local ', provider);

    const update = sent.find((m) => m.type === 'doc_update');
    expect(update).toMatchObject({ documentId: 'doc_1', seq: 1 });
    expect(update.bootstrap).toBeUndefined();
    expect(provider.pendingCount).toBe(1);
    expect(onLocalEdit).toHaveBeenCalledOnce();

    const room = LoroDoc.fromSnapshot(ROOM);
    room.import(fromB64(update.update));
    expect(room.getText('t').toString()).toContain('local ');

    deliver({ documentId: 'doc_1', seq: 1, type: 'doc_ack' });
    expect(provider.pendingCount).toBe(0);
  });

  it('sends what is still unacked again after rejoining', () => {
    const { deliver, doc, provider, ready, sent } = open();
    provider.connect();
    ready();
    deliver(synced());
    edit(doc, 'offline ', provider);

    ready();
    deliver(synced({ update: b64(new Uint8Array()) }));

    const updates = sent.filter((m) => m.type === 'doc_update');
    expect(updates).toHaveLength(2);
    const room = LoroDoc.fromSnapshot(ROOM);
    room.import(fromB64(updates[1].update));
    expect(room.getText('t').toString()).toContain('offline ');
  });

  it('holds its presence until the room answered, then sends it as Loro presence', async () => {
    const { awareness, deliver, provider, ready, sent } = open();
    const stop = awareness.subscribeLocalUpdates((update) => provider.sendAwareness(update));

    provider.connect();
    ready();
    provider.sendAwareness(new Uint8Array([1]));
    expect(sent.filter((m) => m.type === 'doc_awareness')).toEqual([]);

    awareness.setLocalState({ name: 'A' } as any);
    deliver(synced());
    // Presence written twice in one millisecond is held back to the next one.
    await new Promise((resolve) => setTimeout(resolve, 5));
    stop();

    const presence = sent.filter((m) => m.type === 'doc_awareness');
    expect(presence.length).toBeGreaterThan(0);
    expect(presence.at(-1).clientID).toBeUndefined();
    const peer = new LoroAwareness('peer');
    peer.apply(fromB64(presence.at(-1).state));
    expect(peer.getStates().get(awareness.clientId)).toMatchObject({ name: 'A' });
  });

  it('applies the presence the room relays', () => {
    const { awareness, deliver, provider, ready } = open();
    const peer = new LoroAwareness('peer');
    let update: Uint8Array = new Uint8Array();
    const stop = peer.subscribeLocalUpdates((bytes) => (update = bytes));
    peer.setLocalState({ name: 'Ann' } as any);
    stop();

    provider.connect();
    ready();
    deliver(synced());
    deliver({ documentId: 'doc_1', state: b64(update), type: 'doc_awareness' });

    expect(awareness.getStates().get('peer')).toMatchObject({ name: 'Ann' });
  });

  it('reports a reset when the room epoch changed under it', () => {
    const onReset = vi.fn();
    const { deliver, provider, ready } = open({ onReset });

    provider.connect();
    ready();
    deliver(synced());
    deliver(synced({ epoch: 'e2', reset: true }));

    expect(onReset).toHaveBeenCalledWith('epoch');
  });

  it('fails as unreadable, instead of starting over, when a fresh doc cannot take the room state', () => {
    // Starting over would hand the same bytes to another fresh doc, forever.
    const onFailure = vi.fn();
    const onReset = vi.fn();
    const { deliver, provider, ready } = open({ onFailure, onReset });

    provider.connect();
    ready();
    deliver(synced({ update: b64(new Uint8Array([1, 2, 3, 4])) }));

    expect(onReset).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ code: 'room_unreadable' }));
  });

  it('starts over when a doc that holds the room cannot take a later state', () => {
    const onReset = vi.fn();
    const { deliver, provider, ready } = open({ onReset });

    provider.connect();
    ready();
    deliver(synced());
    ready();
    deliver(synced({ update: b64(new Uint8Array([1, 2, 3, 4])) }));

    expect(onReset).toHaveBeenCalledWith('epoch');
  });

  it('keeps an update the room refused for a missing dependency and sends it again', async () => {
    vi.useFakeTimers();
    try {
      const { deliver, doc, provider, ready, sent } = open();
      provider.connect();
      ready();
      deliver(synced());
      edit(doc, 'first ', provider);
      edit(doc, 'second ', provider);
      const firstTwo = sent.filter((m) => m.type === 'doc_update');

      // The room lacks what the second depends on: no ack, an `invalid` refusal.
      deliver({ documentId: 'doc_1', seq: 1, type: 'doc_ack' });
      deliver({ code: 'invalid', documentId: 'doc_1', message: '', type: 'doc_error' });
      expect(provider.pendingCount).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);

      const resent = sent.filter((m) => m.type === 'doc_update').slice(firstTwo.length);
      expect(resent).toHaveLength(1);
      expect(resent[0].update).toBe(firstTwo[1].update);
      expect(provider.pendingCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resends only the unacked updates after rejoining, not the whole history', () => {
    const { deliver, doc, provider, ready, sent } = open();
    provider.connect();
    ready();
    deliver(synced());
    edit(doc, 'acked ', provider);
    deliver({ documentId: 'doc_1', seq: 1, type: 'doc_ack' });
    edit(doc, 'unacked ', provider);
    const before = sent.filter((m) => m.type === 'doc_update');

    ready();
    deliver(synced({ update: b64(new Uint8Array()) }));

    const after = sent.filter((m) => m.type === 'doc_update').slice(before.length);
    expect(after.map((m) => m.update)).toEqual([before[1].update]);
  });

  it('starts over when the room keeps refusing what it holds back', async () => {
    vi.useFakeTimers();
    try {
      const onReset = vi.fn();
      const { deliver, doc, provider, ready } = open({ onReset });
      provider.connect();
      ready();
      deliver(synced());
      edit(doc, 'x', provider);
      for (let round = 0; round < 5; round++) {
        deliver({ code: 'invalid', documentId: 'doc_1', message: '', type: 'doc_error' });
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(onReset).toHaveBeenCalledWith('epoch');
    } finally {
      vi.useRealTimers();
    }
  });

  it('replays sync to a listener that subscribes after the room answered', async () => {
    const { deliver, provider, ready } = open();

    provider.connect();
    ready();
    deliver(synced());
    const late = vi.fn();
    provider.on('sync', late);
    await Promise.resolve();

    expect(late).toHaveBeenCalledWith(true);
  });

  it('reports a page at its size cap as blocked, staying in the room', () => {
    const onBlocked = vi.fn();
    const onStatus = vi.fn();
    const { deliver, provider, ready } = open({ onBlocked, onStatus });

    provider.connect();
    ready();
    deliver(synced({ capacity: 'near_full' }));
    deliver({ capacity: 'full', documentId: 'doc_1', type: 'doc_capacity' });

    expect(onBlocked).toHaveBeenCalledWith('too_large');
    expect(onStatus).not.toHaveBeenCalledWith('error');
  });

  // A room full on join holds the page and maybe edits it has not stored: the page
  // is in it, so it leaves the way a member who filled it up does (the room drop).
  it('reports a room full on join after it synced', () => {
    const order: string[] = [];
    const { deliver, provider, ready } = open({
      onBlocked: () => order.push('blocked'),
      onStatus: (status: string) => order.push(status),
    });

    provider.connect();
    ready();
    deliver(synced({ capacity: 'full' }));

    expect(order.filter((event) => event !== 'connecting')).toEqual(['synced', 'blocked']);
  });

  it('reports a deleted page as blocked instead of a sync failure', () => {
    const onBlocked = vi.fn();
    const onFailure = vi.fn();
    const { deliver, provider, ready } = open({ onBlocked, onFailure });

    provider.connect();
    ready();
    deliver({ code: 'doc_deleted', documentId: 'doc_1', message: 'deleted', type: 'doc_error' });

    expect(onBlocked).toHaveBeenCalledWith('deleted');
    expect(onFailure).not.toHaveBeenCalled();
  });
});
