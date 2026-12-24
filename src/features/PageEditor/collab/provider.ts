import type {
  DocumentChannel,
  GatewayMuxClient,
  GatewayMuxStatus,
  MuxDocCapacity,
  MuxDocServerMessage,
} from '@lobechat/agent-gateway-client';
import type { DocumentSizeInfo } from '@lobechat/types';
import type { LoroAwareness, LoroProvider, LoroProviderEvent } from '@lobehub/editor/loro';
import type { decodeImportBlobMeta, LoroDoc } from 'loro-crdt';

type Listener = (...args: any[]) => void;

export type PageCollabAccess = 'edit' | 'view';

export type PageCollabStatus = 'connecting' | 'error' | 'offline' | 'synced';

export type PageCollabResetReason = 'epoch';

/** The room could not be joined: it answered with an error, or never synced in time. */
export interface PageCollabFailure {
  code: string;
  /** Time since the subscription was sent. */
  elapsedMs: number;
  message?: string;
}

/** How long a subscription may wait for the room's first sync before it counts as failed. */
export const PAGE_ROOM_SYNC_TIMEOUT_MS = 10_000;

// A sync timer that runs this much past its time ran late because the page's own
// main thread was busy, not because the room was silent: the room's answer may be
// queued right behind it.
const SYNC_TIMER_STALL_MS = 1000;

/** This client cannot read the room's state (another CRDT, version, or a corrupt room). */
export const PAGE_ROOM_UNREADABLE_CODE = 'room_unreadable';

// The room refuses an update whose dependencies it lacks (`invalid`, no ack); the
// client keeps it and sends what is unacked again, in order, a little later.
const INVALID_RESEND_DELAY_MS = 500;
const MAX_INVALID_RESENDS = 3;

export type PageCollabBlockedReason = 'deleted' | 'too_large';

/**
 * `doc_error` code of an update the room refused because the page is past its
 * plan's size limit and the update adds content. Not acked, never applied.
 */
export const PAGE_ROOM_SIZE_BLOCKED_CODE = 'doc_size_blocked';

export interface PageCollabProviderOptions {
  /**
   * Reads which ops a local update carries, so an update that adds content is
   * kept from a blocked room. Passed in with Loro, which loads lazily; without
   * it the room's refusal is the only check.
   */
  decodeImportBlobMeta?: typeof decodeImportBlobMeta;
}

const BLOCKED_REASON: Record<string, PageCollabBlockedReason> = {
  doc_deleted: 'deleted',
  doc_too_large: 'too_large',
};

export interface PageCollabProviderEvents {
  onAccess?: (access: PageCollabAccess) => void;
  onBlocked?: (reason: PageCollabBlockedReason) => void;
  onCapacity?: (capacity: MuxDocCapacity) => void;
  onFailure?: (failure: PageCollabFailure) => void;
  /** This member changed the page, as opposed to the editor syncing it. */
  onLocalEdit?: () => void;
  onPendingChange?: (pending: number) => void;
  onReset?: (reason: PageCollabResetReason) => void;
  /** The stored page's size against its plan's limit, as the room relays it. */
  onSize?: (size: DocumentSizeInfo) => void;
  /**
   * An edit that adds content was refused because the page is past its size
   * limit (by the room, or kept back here). The local doc holds ops the room
   * will never take, so the page must start over from the room; this provider
   * sends nothing more.
   */
  onSizeRefused?: () => void;
  onStatus?: (status: PageCollabStatus) => void;
}

const toBase64 = (bytes: Uint8Array) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

const fromBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

class Emitter {
  private listeners = new Map<string, Set<Listener>>();

  emit(type: string, ...args: unknown[]) {
    this.listeners.get(type)?.forEach((cb) => cb(...args));
  }

  off(type: string, cb: Listener) {
    this.listeners.get(type)?.delete(cb);
  }

  on(type: string, cb: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(cb);
  }

  listenerCount(type: string) {
    return this.listeners.get(type)?.size ?? 0;
  }
}

/**
 * The transport of a page's Loro room over the gateway mux socket, the provider
 * the lobe-editor Loro plugin binds to. The room is seeded by the server, so a
 * client never bootstraps it: it imports the room's state, sends every local
 * commit as an update, and relays presence as opaque EphemeralStore bytes.
 */
export class PageCollabProvider extends Emitter implements LoroProvider {
  private channel: DocumentChannel | null = null;
  private epoch: string | undefined;
  private seq = 0;
  // Unacked updates by seq, kept until the room acks them.
  private readonly pending = new Map<number, Uint8Array>();
  private invalidResends = 0;
  private resendTimer: ReturnType<typeof setTimeout> | undefined;
  private waitingForSeed = false;
  private synced = false;
  private acceptsEdits = false;
  // The hub refuses anything for the document until its subscribe settles, and a
  // refusal before the first sync fails the join.
  private subscribed = false;
  private failed = false;
  private resetting = false;
  private subscribedAt = 0;
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private browserOffline = false;
  // The room takes only deletions while the stored page is past its size limit.
  private sizeBlocked = false;
  // A growing edit was refused; the page starts over from the room.
  private sizeRefused = false;

  constructor(
    private readonly documentId: string,
    private readonly doc: LoroDoc,
    readonly awareness: LoroAwareness,
    private readonly mux: GatewayMuxClient,
    private readonly events: PageCollabProviderEvents = {},
    private readonly options: PageCollabProviderOptions = {},
  ) {
    super();
  }

  get pendingCount() {
    return this.pending.size;
  }

  // The binding may subscribe after the room already answered (the editor
  // mounts later than the provider connects), so late `sync` listeners replay it.
  on(type: LoroProviderEvent | string, cb: Listener) {
    super.on(type, cb);
    if (type === 'sync' && this.synced) queueMicrotask(() => cb(true));
  }

  off(type: LoroProviderEvent | string, cb: Listener) {
    super.off(type, cb);
  }

  connect() {
    if (this.channel) return;
    this.listenToBrowser(true);
    this.emit('status', { status: 'connecting' });
    this.events.onStatus?.('connecting');
    this.channel = this.mux.openDocument(this.documentId, {
      onMessage: this.handleMessage,
      onReady: this.subscribe,
      onStatus: this.handleStatus,
    });
  }

  disconnect() {
    if (!this.channel) return;
    this.listenToBrowser(false);
    this.channel.close();
    this.channel = null;
    this.subscribed = false;
    this.emit('status', { status: 'disconnected' });
  }

  destroy() {
    clearTimeout(this.syncTimer);
    clearTimeout(this.resendTimer);
    this.disconnect();
  }

  /** Joins the room again after a failure. */
  retry() {
    this.failed = false;
    this.events.onStatus?.('connecting');
    if (this.channel) this.subscribe();
    else this.connect();
  }

  /** A Loro update this member committed; the plugin sends every local commit here. */
  sendUpdate(update: Uint8Array) {
    // Everything after a refused edit builds on it, so the room would refuse it too.
    if (this.sizeRefused) return;
    if (this.sizeBlocked && this.addsContent(update)) {
      this.refuseForSize();
      return;
    }
    if (this.acceptsEdits) this.events.onLocalEdit?.();
    const seq = ++this.seq;
    this.pending.set(seq, update);
    this.events.onPendingChange?.(this.pending.size);
    this.channel?.send({
      documentId: this.documentId,
      seq,
      type: 'doc_update',
      update: toBase64(update),
    });
  }

  /** This member's presence as an EphemeralStore update. */
  sendAwareness(update: Uint8Array) {
    if (!this.subscribed) return;
    this.channel?.send({
      documentId: this.documentId,
      state: toBase64(update),
      type: 'doc_awareness',
    });
  }

  // The room's own check: an update applies past the limit only if all its ops delete.
  private addsContent(update: Uint8Array) {
    const decode = this.options.decodeImportBlobMeta;
    if (!decode) return false;
    try {
      const meta = decode(update, false);
      const { changes } = this.doc.exportJsonUpdates(
        meta.partialStartVersionVector,
        meta.partialEndVersionVector,
      );
      return changes.some((change) => change.ops.some((op) => op.content.type !== 'delete'));
    } catch (error) {
      console.warn('[PageCollabProvider] could not read a local update', error);
      return false;
    }
  }

  private refuseForSize() {
    if (this.sizeRefused) return;
    this.sizeRefused = true;
    this.pending.clear();
    clearTimeout(this.resendTimer);
    this.resendTimer = undefined;
    this.events.onPendingChange?.(0);
    this.events.onSizeRefused?.();
  }

  private fail(code: string, message?: string) {
    if (this.failed) return;
    this.failed = true;
    clearTimeout(this.syncTimer);
    this.events.onStatus?.('error');
    this.events.onFailure?.({ code, elapsedMs: Date.now() - this.subscribedAt, message });
  }

  private reset() {
    if (this.resetting) return;
    this.resetting = true;
    this.events.onReset?.('epoch');
  }

  private subscribe = () => {
    this.synced = false;
    this.subscribed = false;
    this.subscribedAt = Date.now();
    this.armSyncTimer();
    this.channel?.send({
      crdt: 'loro',
      documentId: this.documentId,
      ...(this.epoch ? { epoch: this.epoch } : {}),
      type: 'doc_subscribe',
      version: toBase64(this.doc.oplogVersion().encode()),
    });
  };

  // A stalled page gets the room a fresh window instead of failing the join.
  private armSyncTimer() {
    clearTimeout(this.syncTimer);
    const due = Date.now() + PAGE_ROOM_SYNC_TIMEOUT_MS;
    this.syncTimer = setTimeout(() => {
      if (this.synced) return;
      if (Date.now() - due > SYNC_TIMER_STALL_MS) this.armSyncTimer();
      else this.fail('sync_timeout');
    }, PAGE_ROOM_SYNC_TIMEOUT_MS);
  }

  // The mux notices a dead socket only after missed heartbeats, minutes later; the
  // browser says at once that it lost the network.
  private listenToBrowser(on: boolean) {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const method = on ? 'addEventListener' : 'removeEventListener';
    window[method]('offline', this.handleBrowserOffline);
    window[method]('online', this.handleBrowserOnline);
  }

  private handleBrowserOffline = () => {
    if (!this.channel || this.browserOffline) return;
    this.browserOffline = true;
    this.handleStatus('disconnected');
  };

  // A socket that survived the outage gets no new `onReady`: rejoin over it. One that
  // dropped is redialed by the mux, whose `onReady` rejoins.
  private handleBrowserOnline = () => {
    if (!this.browserOffline) return;
    this.browserOffline = false;
    if (this.channel && this.mux.status === 'connected') this.subscribe();
  };

  private handleStatus = (status: GatewayMuxStatus) => {
    if (status !== 'connected') {
      this.synced = false;
      this.subscribed = false;
      this.emit('status', { status: status === 'connecting' ? 'reconnecting' : status });
      this.events.onStatus?.('offline');
    }
  };

  // Before the binding listens the update goes straight into the doc, which the
  // binding reads when it binds; through the binding it is tagged as a remote write.
  private importRemote(update: Uint8Array) {
    if (update.byteLength === 0) return;
    if (this.listenerCount('update') > 0) this.emit('update', update);
    else this.doc.import(update);
  }

  private markSynced() {
    if (this.synced) return;
    clearTimeout(this.syncTimer);
    this.failed = false;
    this.browserOffline = false;
    this.synced = true;
    this.waitingForSeed = false;
    this.emit('status', { status: 'connected' });
    this.emit('sync', true);
    this.acceptsEdits = true;
    this.events.onStatus?.('synced');
  }

  // The room may lack whatever was unacked when the connection dropped, or refused
  // an update whose dependency had not arrived. Each goes again, in order, under a
  // new seq; Loro imports what it already has as a no-op.
  private resendPending() {
    if (this.pending.size === 0) return;
    const updates = [...this.pending.entries()].sort(([a], [b]) => a - b).map(([, u]) => u);
    this.pending.clear();
    const editing = this.acceptsEdits;
    this.acceptsEdits = false;
    for (const update of updates) this.sendUpdate(update);
    this.acceptsEdits = editing;
  }

  private scheduleResend() {
    if (this.resendTimer || this.pending.size === 0) return;
    this.resendTimer = setTimeout(() => {
      this.resendTimer = undefined;
      if (++this.invalidResends > MAX_INVALID_RESENDS) {
        // The room will not take what this doc holds: start over from the room; the
        // page offers the unacked edits again once it is back.
        this.reset();
        return;
      }
      this.resendPending();
    }, INVALID_RESEND_DELAY_MS);
  }

  private reportCapacity(capacity: MuxDocCapacity) {
    this.events.onCapacity?.(capacity);
    if (capacity === 'full') this.events.onBlocked?.('too_large');
  }

  private handleMessage = (message: MuxDocServerMessage) => {
    switch (message.type) {
      case 'doc_synced': {
        if (message.reset && this.epoch && this.epoch !== message.epoch) {
          this.reset();
          return;
        }
        this.subscribed = true;
        this.epoch = message.epoch;
        this.events.onAccess?.(message.access);
        const fresh = this.doc.oplogVersion().length() === 0;
        try {
          this.importRemote(fromBase64(message.update));
        } catch (error) {
          console.warn('[PageCollabProvider] room state could not be imported', error);
          // A fresh doc that cannot take the room's state never will: starting over
          // would hand the same bytes to another fresh doc. Otherwise this doc's own
          // history may be what conflicts (a trim past it): start over from the room.
          if (fresh) this.fail(PAGE_ROOM_UNREADABLE_CODE, (error as Error)?.message);
          else this.reset();
          return;
        }
        // Peers see this member at once instead of at its next renewal.
        this.awareness.renewLocal();
        this.resendPending();
        if (message.capacity) this.reportCapacity(message.capacity);
        if (message.bootstrapped) this.markSynced();
        else this.waitingForSeed = true;
        return;
      }

      case 'doc_update': {
        this.importRemote(fromBase64(message.update));
        if (this.waitingForSeed) this.markSynced();
        return;
      }

      case 'doc_ack': {
        this.invalidResends = 0;
        if (this.pending.delete(message.seq)) this.events.onPendingChange?.(this.pending.size);
        return;
      }

      case 'doc_awareness': {
        if (typeof message.state === 'string') this.awareness.apply(fromBase64(message.state));
        return;
      }

      case 'doc_capacity': {
        this.reportCapacity(message.capacity);
        return;
      }

      case 'doc_size': {
        const { bodyBytes, limit, plan, state } = message;
        this.sizeBlocked = state === 'blocked';
        this.events.onSize?.({ bodyBytes, limit, plan, state });
        return;
      }

      case 'doc_error': {
        // Not a join failure: only this edit was refused, the room still syncs.
        if (message.code === PAGE_ROOM_SIZE_BLOCKED_CODE) {
          this.sizeBlocked = true;
          this.refuseForSize();
          return;
        }
        // Not a sync failure: retrying cannot help, the page stays read-only. Nor is
        // the room's silence after it.
        const blocked = BLOCKED_REASON[message.code];
        if (blocked) {
          if (!this.synced) clearTimeout(this.syncTimer);
          this.events.onBlocked?.(blocked);
          return;
        }
        // A view-only member is still in the room; only their writes are refused.
        if (message.code === 'read_only' || message.code === 'forbidden') {
          this.events.onAccess?.('view');
          return;
        }
        if (message.code === 'invalid' && this.synced) {
          this.scheduleResend();
          return;
        }
        console.warn('[PageCollabProvider]', message.code, message.message);
        if (!this.synced) this.fail(message.code, message.message);
      }
    }
  };
}
