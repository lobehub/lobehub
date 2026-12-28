import { TRPCError } from '@trpc/server';

import { appEnv } from '@/envs/app';
import { gatewayRequestHeaders } from '@/server/utils/gatewayHeaders';

import type { PageCollabCrdt } from './crdt';

export interface PageRoomState {
  bootstrapped: boolean;
  epoch: string;
  // Absent from a gateway that predates conditional server writes.
  serverWriteSeq?: number;
  update: Uint8Array;
}

export class PageRoomConflictError extends Error {
  constructor() {
    super('Page room was bootstrapped by another collaborator');
    this.name = 'PageRoomConflictError';
  }
}

export class PageRoomStaleBaseError extends Error {
  constructor() {
    super('Page room changed after this writer read it');
    this.name = 'PageRoomStaleBaseError';
  }
}

export const PAGE_TOO_LARGE_MESSAGE =
  'This page is too large to store more content. Remove some content from the page, or ask support to trim its history.';

export class PageRoomTooLargeError extends TRPCError {
  constructor() {
    super({ code: 'PAYLOAD_TOO_LARGE', message: PAGE_TOO_LARGE_MESSAGE });
    this.name = 'PageRoomTooLargeError';
  }
}

export const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
export const fromBase64 = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));

export class PageRoomClient {
  constructor(
    private readonly baseUrl: string,
    private readonly serviceToken: string,
  ) {}

  async getState(documentId: string, crdt: PageCollabCrdt = 'yjs'): Promise<PageRoomState> {
    const url = new URL('/api/documents/state', this.baseUrl);
    url.searchParams.set('documentId', documentId);
    if (crdt === 'loro') url.searchParams.set('crdt', 'loro');
    const res = await fetch(url, { headers: this.headers(crdt) });
    if (!res.ok) throw new Error(`Page room state failed: ${res.status}`);
    const body = (await res.json()) as {
      bootstrapped: boolean;
      epoch: string;
      serverWriteSeq?: number;
      update: string;
    };
    return {
      bootstrapped: body.bootstrapped,
      epoch: body.epoch,
      serverWriteSeq: typeof body.serverWriteSeq === 'number' ? body.serverWriteSeq : undefined,
      update: fromBase64(body.update),
    };
  }

  async pushUpdate(
    documentId: string,
    update: Uint8Array,
    {
      crdt = 'yjs',
      ...options
    }: {
      actor?: string;
      baseServerWriteSeq?: number;
      bootstrap?: boolean;
      crdt?: PageCollabCrdt;
    } = {},
  ): Promise<void> {
    const res = await fetch(new URL('/api/documents/update', this.baseUrl), {
      body: JSON.stringify({
        documentId,
        update: toBase64(update),
        ...options,
        ...(crdt === 'loro' ? { crdt } : {}),
      }),
      headers: { ...this.headers(crdt), 'Content-Type': 'application/json' },
      method: 'POST',
    });
    if (res.ok) return;

    const code = await errorCodeOf(res);
    if (code === 'STALE_BASE') throw new PageRoomStaleBaseError();
    // A Loro room trims its history when idle; an update that depends on history
    // older than the trim cannot be imported. A fresh read starts after the trim.
    if (crdt === 'loro' && res.status === 400) throw new PageRoomStaleBaseError();
    if (code === 'DOC_TOO_LARGE') throw new PageRoomTooLargeError();
    if (res.status === 409) throw new PageRoomConflictError();
    throw new Error(`Page room update failed: ${res.status}`);
  }

  /**
   * Drops the page's room once it projected what it holds. Resolves `pending`
   * when the room still has edits its projection has not stored: the room stays
   * and its patrol drops it after the projection lands.
   */
  async dropRoom(
    documentId: string,
    crdt: PageCollabCrdt = 'yjs',
    { reason }: { reason?: 'moved' } = {},
  ): Promise<{ pending: boolean }> {
    const url = new URL('/api/documents/room', this.baseUrl);
    url.searchParams.set('documentId', documentId);
    // `moved`: the page lives on elsewhere, so the room tells its people the page is
    // read-only here rather than deleted. A gateway that predates it reads a plain drop.
    if (reason) url.searchParams.set('reason', reason);
    if (crdt === 'loro') url.searchParams.set('crdt', 'loro');
    const res = await fetch(url, { headers: this.headers(crdt), method: 'DELETE' });
    if (!res.ok) throw new Error(`Page room drop failed: ${res.status}`);
    const body = (await res.json().catch(() => null)) as { pending?: unknown } | null;
    return { pending: body?.pending === true };
  }

  /**
   * Drops a page's size-blocked Loro room (`reason=too_large`): its members are
   * told `doc_too_large` and its unprojected edits are discarded. Resolves
   * `not_blocked` when the room is no longer blocked: it stays, edits and all.
   */
  async leaveBlockedRoom(documentId: string): Promise<'dropped' | 'not_blocked'> {
    const url = new URL('/api/documents/room', this.baseUrl);
    url.searchParams.set('documentId', documentId);
    url.searchParams.set('reason', 'too_large');
    const res = await fetch(url, { headers: this.headers('loro'), method: 'DELETE' });
    if (res.ok) return 'dropped';
    if (res.status === 409 && (await errorCodeOf(res)) === 'ROOM_NOT_BLOCKED') return 'not_blocked';
    throw new Error(`Page room drop failed: ${res.status}`);
  }

  private headers(crdt: PageCollabCrdt = 'yjs') {
    return {
      ...gatewayRequestHeaders(this.serviceToken),
      ...(crdt === 'loro' ? { 'X-Room-Crdt': 'loro' } : {}),
    };
  }
}

const errorCodeOf = async (res: Response) => {
  const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
  return typeof body?.code === 'string' ? body.code : undefined;
};

const toHttpBase = (url: string) => url.replace(/^ws(s?):\/\//, 'http$1://');

export const createPageRoomClient = (): PageRoomClient | null => {
  const baseUrl = appEnv.AGENT_GATEWAY_INTERNAL_URL || appEnv.AGENT_GATEWAY_URL;
  const token = appEnv.AGENT_GATEWAY_SERVICE_TOKEN;
  if (!baseUrl || !token) return null;
  return new PageRoomClient(toHttpBase(baseUrl), token);
};
