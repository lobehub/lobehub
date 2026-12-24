import { LoroAwareness } from '@lobehub/editor/loro';
import { LoroDoc } from 'loro-crdt';
import { describe, expect, it, vi } from 'vitest';

import { PageCollabProvider } from './provider';

const b64 = (bytes: Uint8Array) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const room = new LoroDoc();
room.getText('t').insert(0, 'room text');
room.commit();
const ROOM = room.export({ mode: 'snapshot' });

const open = () => {
  const sent: any[] = [];
  let handler: any;
  const mux = {
    openDocument: vi.fn((_id: string, h: any) => {
      handler = h;
      return { close: vi.fn(), isReady: () => true, send: (m: any) => sent.push(m) && true };
    }),
  };
  const events = {
    onFailure: vi.fn(),
    onPendingChange: vi.fn(),
    onBlocked: vi.fn(),
    onSize: vi.fn(),
    onSizeBlocked: vi.fn(),
    onStatus: vi.fn(),
  };
  const doc = new LoroDoc();
  const provider = new PageCollabProvider(
    'doc_1',
    doc,
    new LoroAwareness(doc.peerIdStr),
    mux as any,
    events,
  );
  provider.connect();
  handler.onReady();
  handler.onMessage({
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
  });
  const updates = () => sent.filter((m) => m.type === 'doc_update');
  return { deliver: (m: any) => handler.onMessage(m), doc, events, provider, updates };
};

// The Loro plugin sends every local commit through the provider.
const commit = (doc: LoroDoc, provider: PageCollabProvider, change: (doc: LoroDoc) => void) => {
  const stop = doc.subscribeLocalUpdates((update) => provider.sendUpdate(update));
  change(doc);
  doc.commit();
  stop();
};

const typeText = (doc: LoroDoc) => doc.getText('t').insert(0, 'more ');
const deleteText = (doc: LoroDoc) => doc.getText('t').delete(0, 4);

const size = (state: string) => ({
  bodyBytes: 600_000,
  documentId: 'doc_1',
  limit: 524_288,
  plan: 'free',
  state,
  type: 'doc_size',
});

describe('PageCollabProvider and the page size limit', () => {
  it('reports the size the room relays', () => {
    const { deliver, events } = open();

    deliver(size('grace'));

    expect(events.onSize).toHaveBeenCalledWith({
      bodyBytes: 600_000,
      limit: 524_288,
      plan: 'free',
      state: 'grace',
    });
  });

  // The room is read-only while the page is past its limit: the edit was never
  // applied, and the page goes read-only instead of starting over.
  it('reads a size refusal as the room turning read-only, not as a failure', () => {
    const { deliver, doc, events, provider } = open();
    commit(doc, provider, typeText);

    deliver({ code: 'doc_size_blocked', documentId: 'doc_1', message: '', type: 'doc_error' });

    expect(events.onSizeBlocked).toHaveBeenCalledTimes(1);
    expect(events.onFailure).not.toHaveBeenCalled();
    expect(events.onBlocked).not.toHaveBeenCalled();
    expect(events.onStatus).not.toHaveBeenCalledWith('error');
  });

  // Only the room decides; a client-side filter of deletions refused real trims
  // (merging paragraphs carries moves and inserts).
  it('sends every edit and leaves refusing it to the room', () => {
    const { deliver, doc, provider, updates } = open();
    deliver(size('blocked'));

    commit(doc, provider, deleteText);
    commit(doc, provider, typeText);

    expect(updates()).toHaveLength(2);
  });

  // The room was dropped so its members can trim the page alone.
  it('reports the room dropping a blocked page as too large', () => {
    const { deliver, events } = open();
    deliver(size('blocked'));

    deliver({ code: 'doc_too_large', documentId: 'doc_1', message: '', type: 'doc_error' });

    expect(events.onBlocked).toHaveBeenCalledWith('too_large');
  });
});
