import { type FileHandle, open } from 'node:fs/promises';
import path from 'node:path';

import type {
  FileTransferFailure,
  FileTransferUpdate,
} from '@lobechat/electron-client-ipc/streaming';

import {
  FILE_CHUNK_BYTES,
  FILE_WINDOW_BYTES,
  type FileWire,
  parsePublisherFileMessage,
  type ViewerFileMessage,
} from './protocol';

const PROGRESS_INTERVAL_MS = 100;

class TransferError extends Error {
  constructor(
    readonly reason: FileTransferFailure,
    message = '',
  ) {
    super(message);
  }
}

interface Outgoing {
  accepted: boolean;
  acked: number;
  batch?: number;
  error?: TransferError;
  file: string;
  id: number;
  offered: boolean;
  savedAs?: string;
}

// One file at a time, read from disk only as fast as the other side writes it.
export class FileSender {
  private readonly queue: Outgoing[] = [];
  private current?: Outgoing;
  private wake?: () => void;
  private lastProgressMs = 0;
  /** Where each batch was dropped, until its last file is settled. */
  private readonly placements = new Map<number, { x: number; y: number }>();
  /** Files of each batch that arrived, by id with their saved name. */
  private readonly arrived = new Map<number, { id: number; savedAs: string }[]>();
  /** Batches asked to be placed, waiting for the Mac's answer. */
  private readonly placing = new Map<number, { id: number; savedAs: string }[]>();

  constructor(
    private readonly deps: {
      /** False when the streamed Mac runs a version without the files channel. */
      available: () => boolean;
      now?: () => number;
      onUpdate: (update: FileTransferUpdate) => void;
      send: (wire: FileWire) => void;
    },
  ) {}

  add(id: number, file: string, batch?: number) {
    this.queue.push({ accepted: false, acked: 0, batch, file, id, offered: false });
    if (!this.current) void this.run();
  }

  /** Drops the batch at this point of the picture once each of its files is settled. */
  place(batch: number, point: { x: number; y: number }) {
    this.placements.set(batch, point);
    this.flushPlacement(batch);
  }

  cancel(id: number) {
    const queued = this.queue.findIndex((item) => item.id === id);
    if (queued !== -1) {
      const [item] = this.queue.splice(queued, 1);
      this.deps.onUpdate({ id, reason: 'cancelled', state: 'failed' });
      this.flushPlacement(item.batch);
    } else if (this.current?.id === id) this.stopCurrent(new TransferError('cancelled'));
  }

  reveal(id: number) {
    this.send({ id, t: 'reveal' });
  }

  onMessage(raw: ArrayBuffer | FileWire) {
    const message = typeof raw === 'string' ? parsePublisherFileMessage(raw) : undefined;
    if (message?.t === 'placed') {
      const files = this.placing.get(message.batch);
      this.placing.delete(message.batch);
      if (!files || !message.dropped) return;
      for (const { id, savedAs } of files)
        this.deps.onUpdate({ id, placedIn: message.app ?? '', savedAs, state: 'done' });
      return;
    }
    const { current } = this;
    if (!message || message.id !== current?.id) return;
    switch (message.t) {
      case 'accept': {
        current.accepted = true;
        break;
      }
      case 'ack': {
        current.acked = message.received;
        break;
      }
      case 'done': {
        current.savedAs = message.name;
        break;
      }
      case 'error': {
        // The Mac has already dropped the file: there is nothing left to cancel there.
        current.offered = false;
        current.error = new TransferError(message.code, message.message);
        break;
      }
    }
    this.wake?.();
  }

  /** The session ended: whatever is not sent yet fails. */
  close() {
    this.placements.clear();
    this.arrived.clear();
    this.placing.clear();
    for (const { id } of this.queue.splice(0))
      this.deps.onUpdate({ id, reason: 'ended', state: 'failed' });
    this.stopCurrent(new TransferError('ended'));
  }

  private stopCurrent(error: TransferError) {
    if (!this.current) return;
    this.current.error ??= error;
    this.wake?.();
  }

  private async run() {
    for (let item = this.queue.shift(); item; item = this.queue.shift()) {
      this.current = item;
      try {
        const savedAs = await this.transfer(item);
        if (item.batch !== undefined)
          this.arrived.set(item.batch, [
            ...(this.arrived.get(item.batch) ?? []),
            { id: item.id, savedAs },
          ]);
        this.deps.onUpdate({ id: item.id, savedAs, state: 'done' });
      } catch (error) {
        if (item.offered) this.send({ id: item.id, t: 'cancel' });
        const { message, reason } =
          error instanceof TransferError
            ? error
            : new TransferError('unreadable', (error as Error).message);
        this.deps.onUpdate({ id: item.id, message, reason, state: 'failed' });
      }
      this.current = undefined;
      this.flushPlacement(item.batch);
    }
  }

  /** Asks the Mac to place a batch once it was dropped somewhere and none of its files is pending. */
  private flushPlacement(batch: number | undefined) {
    if (batch === undefined) return;
    const point = this.placements.get(batch);
    if (!point) return;
    const pending = (item: Outgoing | undefined) => item?.batch === batch;
    if (pending(this.current) || this.queue.some(pending)) return;
    this.placements.delete(batch);
    const files = this.arrived.get(batch) ?? [];
    this.arrived.delete(batch);
    if (files.length === 0) return;
    this.placing.set(batch, files);
    this.send({ batch, t: 'place', ...point });
  }

  private async transfer(item: Outgoing): Promise<string> {
    if (!this.deps.available()) throw new TransferError('outdated');
    const handle = await open(item.file, 'r');
    try {
      const stat = await handle.stat();
      if (stat.isDirectory()) throw new TransferError('folder');
      if (!stat.isFile()) throw new TransferError('unreadable');
      if (item.error) throw item.error;
      item.offered = true;
      this.send({
        batch: item.batch,
        id: item.id,
        name: path.basename(item.file),
        size: stat.size,
        t: 'offer',
      });
      await this.until(item, () => item.accepted);
      await this.stream(item, handle, stat.size);
      await this.until(item, () => item.savedAs !== undefined);
      return item.savedAs!;
    } finally {
      await handle.close();
    }
  }

  private async stream(item: Outgoing, handle: FileHandle, size: number) {
    let sent = 0;
    while (sent < size) {
      await this.until(item, () => sent - item.acked < FILE_WINDOW_BYTES);
      const chunk = Buffer.allocUnsafe(Math.min(FILE_CHUNK_BYTES, size - sent));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, sent);
      if (item.error) throw item.error;
      if (bytesRead === 0) throw new TransferError('unreadable', 'The file changed while sending');
      this.deps.send(chunk.subarray(0, bytesRead));
      sent += bytesRead;
      this.reportProgress(item, size);
    }
  }

  private async until(item: Outgoing, condition: () => boolean) {
    while (!item.error && !condition()) {
      const { promise, resolve } = Promise.withResolvers<void>();
      this.wake = resolve;
      await promise;
    }
    if (item.error) throw item.error;
  }

  private reportProgress(item: Outgoing, size: number) {
    const now = (this.deps.now ?? Date.now)();
    if (now - this.lastProgressMs < PROGRESS_INTERVAL_MS) return;
    this.lastProgressMs = now;
    this.deps.onUpdate({ id: item.id, sent: item.acked, size, state: 'sending' });
  }

  private send(message: ViewerFileMessage) {
    this.deps.send(JSON.stringify(message));
  }
}
