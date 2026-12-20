import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  type LoopDeviceCredential,
  normalizeDeviceGatewayUrl,
} from '@lobechat/device-gateway-client';
import {
  applyTextSnapshot,
  isSequencedSnapshot,
} from '@lobechat/heterogeneous-agents/textSnapshot';
import { z } from 'zod';

const finish = z.enum(['stop', 'error', 'interrupted']);
export type Finish = z.infer<typeof finish>;
const ack = z.object({
  sourceSeq: z.number().int().nonnegative(),
  retryFrom: z.number().int().positive().optional(),
  topicId: z.string().min(1).optional(),
  stopRequested: z.boolean().optional(),
  finishReason: finish.optional(),
  resyncSnapshots: z.array(z.enum(['text', 'reasoning'])).optional(),
});
const streamEvent = z.object({
  data: z.record(z.string(), z.unknown()).nullish(),
  operationId: z.string(),
  stepIndex: z.number().int().nonnegative(),
  timestamp: z.number().int().nonnegative(),
  type: z.string().min(1),
});
export type DelegatedTransportOptions = {
  argsDigest: string;
  deviceId: string;
  dispatchId: string;
  getAuth: () => LoopDeviceCredential;
  operationId: string;
  sessionId: string;
  workspaceId?: string;
};
type Channel = 'text' | 'reasoning';
type EventItem = { sourceSeq: number; eventKey: string; event: z.infer<typeof streamEvent> };
type Buffered = { item: EventItem; replace?: { channel: Channel; text: string } };
const maxBatch = 496 * 1024;

/** Only the host can authorize this operation. Keep the currently unconfirmed
 * slice in memory and backpressure the child process during network loss. */
export class DelegatedTransport {
  constructor(private readonly opts: DelegatedTransportOptions) {}
  private readonly producerId = randomUUID();
  private current = { text: '', reasoning: '' };
  private buffer: Buffered[] = [];
  private bytes = 0;
  private queued = 0;
  private closed = false;
  sourceSeq = 0;
  sawError = false;
  interrupted = false;

  private async post(body: Record<string, unknown>) {
    const { deviceId, dispatchId, argsDigest, sessionId, operationId, workspaceId } = this.opts;
    const serialized = JSON.stringify({
      ...body,
      deviceId,
      dispatchId,
      argsDigest,
      sessionId,
      producerId: this.producerId,
    });
    if (Buffer.byteLength(serialized) > 512 * 1024)
      throw new Error('External batch exceeds byte limit');
    for (let retry = 0; retry < 6; retry++) {
      if (this.closed) break;
      const auth = this.opts.getAuth();
      const server = normalizeDeviceGatewayUrl(auth.serverUrl);
      if (!server || !auth.token || auth.tokenType === 'serviceToken') break;
      const response = await fetch(
        server + '/api/loop/v1/turns/' + encodeURIComponent(operationId) + '/external',
        {
          body: serialized,
          method: 'POST',
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
          headers: {
            'Content-Type': 'application/json',
            [auth.tokenType === 'apiKey' ? 'X-API-Key' : 'Oidc-Auth']: auth.token,
            ...(workspaceId && { 'X-Workspace-Id': workspaceId }),
          },
        },
      ).catch(() => undefined);
      if (response?.ok) {
        const value = await response.json().catch(() => undefined);
        const received = ack.safeParse(value);
        if (received.success) return received.data;
      } else if (response && response.status < 500 && ![408, 429].includes(response.status)) break;
      if (retry < 5) await delay(100 * 2 ** retry);
    }
    throw new Error('External transcript was not acknowledged');
  }
  close() {
    this.closed = true;
  }
  async claim() {
    const result = await this.post({ mode: 'claim' });
    if (result.stopRequested || result.sourceSeq || result.finishReason || !result.topicId)
      throw new Error('External run is closed');
    return result.topicId;
  }
  async probe() {
    const result = await this.post({ mode: 'probe' });
    return !!result.stopRequested || !!result.finishReason;
  }
  async seal(finishReason: Finish) {
    const { sourceSeq } = this;
    const sealed = await this.post({ mode: 'finish', sourceSeq, finishReason });
    if (sealed.sourceSeq !== sourceSeq || sealed.finishReason !== finishReason)
      throw new Error('Incomplete transcript');
    return {
      success: finishReason === 'stop',
      content: '',
      state: { sessionId: this.opts.sessionId, sourceSeq, finishReason },
    };
  }

  async append(raw: string) {
    const event = streamEvent.parse(JSON.parse(raw));
    if (event.operationId !== this.opts.operationId) throw new Error('External operation mismatch');
    const data = event.data ?? {};
    event.data = data;
    if (event.type === 'error') this.sawError = true;
    if (
      event.type === 'agent_runtime_end' &&
      ['interrupted', 'stopped', 'cancelled'].includes(String(data.finishReason))
    )
      this.interrupted = true;
    let replace: Buffered['replace'];
    if (!data.parentToolCallId) {
      if (event.type === 'stream_start' && data.newStep) this.current = { text: '', reasoning: '' };
      const channel = data.chunkType;
      if (event.type === 'stream_chunk' && (channel === 'text' || channel === 'reasoning')) {
        const text = data[channel === 'text' ? 'content' : 'reasoning'];
        if (typeof text === 'string') {
          const previous = this.current[channel];
          if (isSequencedSnapshot(data)) {
            if (data.snapshotMode === 'splice' && Number(data.snapshotOffset) > previous.length)
              throw new Error('Provider snapshot gap');
            const full = applyTextSnapshot(previous, {
              content: text,
              mode: data.snapshotMode as 'replace' | 'splice',
              offset: Number(data.snapshotOffset),
            });
            this.current[channel] = full;
            if (data.snapshotMode === 'splice') replace = { channel, text: full };
          } else this.current[channel] += text;
        }
      }
    }
    const item = { event, sourceSeq: ++this.queued, eventKey: randomUUID() };
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (size > maxBatch) throw new Error('External event exceeds byte limit');
    if (this.bytes + size > maxBatch || this.buffer.length >= 64) await this.flush();
    this.buffer.push({ item, replace });
    this.bytes += size;
  }

  async flush() {
    let stagnant = 0;
    while (this.buffer.length) {
      const pending = this.buffer.map((entry) => entry.item);
      const result = await this.post({ mode: 'batch', events: pending });
      if (result.stopRequested) {
        this.interrupted = true;
        throw new Error('External run was stopped');
      }
      if (result.sourceSeq < this.sourceSeq || result.sourceSeq > pending.at(-1)!.sourceSeq)
        throw new Error('Invalid transcript progress');
      stagnant = result.sourceSeq === this.sourceSeq ? stagnant + 1 : 0;
      if (stagnant > 3) throw new Error('External transcript stalled');
      this.sourceSeq = result.sourceSeq;
      this.buffer = this.buffer.filter(({ item }) => item.sourceSeq > this.sourceSeq);
      for (const channel of result.resyncSnapshots ?? []) {
        for (const { item, replace } of this.buffer) {
          if (replace?.channel !== channel) continue;
          const data = item.event.data!;
          data.snapshotMode = 'replace';
          delete data.snapshotOffset;
          data[channel === 'text' ? 'content' : 'reasoning'] = replace.text;
        }
      }
    }
    this.bytes = 0;
  }
}
