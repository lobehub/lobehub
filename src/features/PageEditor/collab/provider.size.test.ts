import { LoroAwareness } from '@lobehub/editor/loro';
import { decodeImportBlobMeta, LoroDoc } from 'loro-crdt';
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
    onSize: vi.fn(),
    onSizeRefused: vi.fn(),
    onStatus: vi.fn(),
  };
  const doc = new LoroDoc();
  const provider = new PageCollabProvider(
    'doc_1',
    doc,
    new LoroAwareness(doc.peerIdStr),
    mux as any,
    events,
    { decodeImportBlobMeta },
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

  // The room refused an update that adds content; it was never applied, so
  // nothing this client sent after it can apply either.
  it('drops what the room refused for the size limit and asks for a rollback', () => {
    const { deliver, doc, events, provider } = open();
    commit(doc, provider, typeText);
    expect(provider.pendingCount).toBe(1);

    deliver({ code: 'doc_size_blocked', documentId: 'doc_1', message: '', type: 'doc_error' });

    expect(events.onSizeRefused).toHaveBeenCalledTimes(1);
    expect(provider.pendingCount).toBe(0);
    expect(events.onFailure).not.toHaveBeenCalled();
    expect(events.onStatus).not.toHaveBeenCalledWith('error');
  });

  it('keeps an edit that adds content to itself while the page is blocked', () => {
    const { deliver, doc, events, provider, updates } = open();
    deliver(size('blocked'));

    commit(doc, provider, typeText);

    expect(updates()).toHaveLength(0);
    expect(events.onSizeRefused).toHaveBeenCalledTimes(1);
  });

  it('still sends deletions while the page is blocked', () => {
    const { deliver, doc, events, provider, updates } = open();
    deliver(size('blocked'));

    commit(doc, provider, deleteText);

    expect(updates()).toHaveLength(1);
    expect(events.onSizeRefused).not.toHaveBeenCalled();
  });

  it('sends edits again once the page is no longer blocked', () => {
    const { deliver, doc, provider, updates } = open();
    deliver(size('blocked'));
    deliver(size('grace'));

    commit(doc, provider, typeText);

    expect(updates()).toHaveLength(1);
  });
});
