import { rmSync } from 'node:fs';
import { type FileHandle, mkdir, open } from 'node:fs/promises';
import path from 'node:path';

import { keepDownload, partialPath } from './downloads';
import {
  type FileWire,
  parseViewerFileMessage,
  type PublisherFileMessage,
  type ViewerFileMessage,
} from './protocol';

export interface DropOutcome {
  app?: string;
  dropped: boolean;
}

interface Incoming {
  batch?: number;
  handle: FileHandle;
  id: number;
  name: string;
  partial: string;
  received: number;
  size: number;
}

const MAX_ERROR_LENGTH = 500;

// A file is hidden under a temporary name until it is whole, and never replaces another one.
export class FileReceiver {
  private current?: Incoming;
  /** On disk but not whole; removed synchronously on close, as the host process exits right after. */
  private partial?: string;
  private readonly saved = new Map<number, string>();
  /** Saved files of each dropped batch, until the viewer says where to place them. */
  private readonly batches = new Map<number, string[]>();
  private queue = Promise.resolve();
  private closed = false;

  constructor(
    private readonly deps: {
      allowed: () => boolean;
      directory: string;
      /** Drops files at a point of the picture; absent where this Mac cannot. */
      place?: (files: string[], point: { x: number; y: number }) => Promise<DropOutcome>;
      /** Largest file the session may receive now (the relay's limit), or undefined for any size. */
      maxBytes?: () => number | null | undefined;
      reveal: (file: string) => void;
      send: (wire: string) => void;
    },
  ) {}

  /** Handles messages strictly in order: writes are asynchronous and bytes follow their offer. */
  onMessage(raw: ArrayBuffer | FileWire): Promise<void> {
    this.queue = this.queue.then(() => (this.closed ? undefined : this.handle(raw)));
    return this.queue;
  }

  close() {
    this.closed = true;
    this.discardPartial();
  }

  private async handle(raw: ArrayBuffer | FileWire) {
    if (typeof raw !== 'string') {
      await this.write(raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw);
      return;
    }
    const message = parseViewerFileMessage(raw);
    if (message?.t === 'offer') await this.accept(message);
    else if (message?.t === 'cancel' && message.id === this.current?.id) await this.abandon();
    else if (message?.t === 'place') await this.place(message);
    else if (message?.t === 'reveal' && this.deps.allowed()) {
      const file = this.saved.get(message.id);
      if (file) this.deps.reveal(file);
    }
  }

  private async accept({ batch, id, name, size }: Extract<ViewerFileMessage, { t: 'offer' }>) {
    await this.abandon();
    if (!this.deps.allowed()) {
      this.reply({ code: 'not_allowed', id, message: '', t: 'error' });
      return;
    }
    const maxBytes = this.deps.maxBytes?.();
    if (typeof maxBytes === 'number' && size > maxBytes) {
      this.reply({ code: 'too_large_for_relay', id, message: String(maxBytes), t: 'error' });
      return;
    }
    const partial = partialPath(this.deps.directory);
    try {
      await mkdir(this.deps.directory, { recursive: true });
      this.partial = partial;
      const handle = await open(partial, 'wx');
      if (this.closed) {
        await handle.close();
        this.discardPartial(partial);
        return;
      }
      this.current = { batch, handle, id, name, partial, received: 0, size };
      this.reply({ id, t: 'accept' });
      if (size === 0) await this.finish(this.current);
    } catch (error) {
      await this.fail(id, error);
    }
  }

  private async write(bytes: Uint8Array) {
    const { current } = this;
    // What was on its way when a file failed or was cancelled still arrives.
    if (!current) return;
    try {
      if (current.received + bytes.length > current.size)
        throw new Error('More bytes than announced');
      await current.handle.writeFile(bytes);
      current.received += bytes.length;
      this.reply({ id: current.id, received: current.received, t: 'ack' });
      if (current.received === current.size) await this.finish(current);
    } catch (error) {
      await this.fail(current.id, error);
    }
  }

  private async finish(incoming: Incoming) {
    await incoming.handle.close();
    this.current = undefined;
    if (this.closed) return;
    const file = await keepDownload(incoming.partial, this.deps.directory, incoming.name);
    this.partial = undefined;
    this.saved.set(incoming.id, file);
    if (incoming.batch !== undefined)
      this.batches.set(incoming.batch, [...(this.batches.get(incoming.batch) ?? []), file]);
    this.reply({ id: incoming.id, name: path.basename(file), t: 'done' });
  }

  private async place({ batch, x, y }: Extract<ViewerFileMessage, { t: 'place' }>) {
    const files = this.batches.get(batch) ?? [];
    this.batches.delete(batch);
    let outcome: DropOutcome = { dropped: false };
    // Dropping acts on the Mac's apps as a mouse would, so only for a viewer still at its desktop.
    if (files.length > 0 && this.deps.place && this.deps.allowed()) {
      try {
        outcome = await this.deps.place(files, { x, y });
      } catch (error) {
        console.error('[streamHost] could not drop files', error);
      }
    }
    const app = outcome.app?.slice(0, 256);
    this.reply({ batch, dropped: outcome.dropped, t: 'placed', ...(app ? { app } : {}) });
  }

  private async fail(id: number, error: unknown) {
    await this.abandon();
    const { code, message } = error as NodeJS.ErrnoException;
    this.reply({
      code: code === 'EPERM' || code === 'EACCES' ? 'downloads_denied' : 'write_failed',
      id,
      message: String(message ?? error).slice(0, MAX_ERROR_LENGTH),
      t: 'error',
    });
  }

  private async abandon() {
    const { current } = this;
    this.current = undefined;
    await current?.handle.close().catch(() => {});
    this.discardPartial();
  }

  private discardPartial(partial = this.partial) {
    this.partial = undefined;
    if (!partial) return;
    try {
      rmSync(partial, { force: true });
    } catch (error) {
      console.error('[streamHost] could not remove a partial file', error);
    }
  }

  private reply(message: PublisherFileMessage) {
    if (!this.closed) this.deps.send(JSON.stringify(message));
  }
}
