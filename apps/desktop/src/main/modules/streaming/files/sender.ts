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

  constructor(
    private readonly deps: {
      /** False when the streamed Mac runs a version without the files channel. */
      available: () => boolean;
      now?: () => number;
      onUpdate: (update: FileTransferUpdate) => void;
      send: (wire: FileWire) => void;
    },
  ) {}

  add(id: number, file: string) {
    this.queue.push({ accepted: false, acked: 0, file, id, offered: false });
    if (!this.current) void this.run();
  }

  cancel(id: number) {
    const queued = this.queue.findIndex((item) => item.id === id);
    if (queued !== -1) {
      this.queue.splice(queued, 1);
      this.deps.onUpdate({ id, reason: 'cancelled', state: 'failed' });
    } else if (this.current?.id === id) this.stopCurrent(new TransferError('cancelled'));
  }

  reveal(id: number) {
    this.send({ id, t: 'reveal' });
  }

  onMessage(raw: ArrayBuffer | FileWire) {
    const message = typeof raw === 'string' ? parsePublisherFileMessage(raw) : undefined;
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
        this.deps.onUpdate({ id: item.id, savedAs: await this.transfer(item), state: 'done' });
      } catch (error) {
        if (item.offered) this.send({ id: item.id, t: 'cancel' });
        const { message, reason } =
          error instanceof TransferError
            ? error
            : new TransferError('unreadable', (error as Error).message);
        this.deps.onUpdate({ id: item.id, message, reason, state: 'failed' });
      }
      this.current = undefined;
    }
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
      this.send({ id: item.id, name: path.basename(item.file), size: stat.size, t: 'offer' });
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
