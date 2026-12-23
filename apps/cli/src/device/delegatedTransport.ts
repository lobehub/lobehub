import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  type LoopDeviceCredential,
  normalizeDeviceGatewayUrl,
} from '@lobechat/device-gateway-client';
import { getEventScope } from '@lobechat/heterogeneous-agents';
import type { ClaudeCodeAccountRouting } from '@lobechat/heterogeneous-agents/quota';
import {
  applyTextSnapshot,
  isSequencedSnapshot,
} from '@lobechat/heterogeneous-agents/textSnapshot';
import type { AgentRunCredential } from '@lobechat/types';
import { z } from 'zod';

import { type SteeringRequest, steeringResult } from './delegatedSteering';

const finish = z.enum(['stop', 'error', 'interrupted']);
export type Finish = z.infer<typeof finish>;
const imageRef = z.object({ id: z.string().min(1), url: z.url({ protocol: /^https?$/ }) });
// The device control package validates what is inside before anything runs.
const login = z.object({
  claudeAccountRouting: z.custom<ClaudeCodeAccountRouting>().optional(),
  runCredential: z.custom<AgentRunCredential>().optional(),
});
const ack = z.object({
  login: login.optional(),
  attachments: z
    .object({
      images: z.array(imageRef),
      files: z.array(
        imageRef.extend({
          fileType: z.string(),
          name: z.string(),
          size: z.number().nonnegative().optional(),
        }),
      ),
    })
    .optional(),
  steering: steeringResult.optional(),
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
type Buffered = { item: EventItem; size: number; replace?: { channel: Channel; text: string } };
const maxBatch = 496 * 1024;

/** Only the host can authorize this operation. Keep the currently unconfirmed
 * slice in memory and backpressure the child process during network loss. */
export class DelegatedTransport {
  constructor(private readonly opts: DelegatedTransportOptions) {}
  private readonly producerId = randomUUID();
  private current = { text: '', reasoning: '' };
  private currentId?: string;
  private lastSnapshot = { text: 0, reasoning: 0 };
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
    // A poll hands out a lease. A missing reply must not take the next
    // message as well. Unconfirmed deliveries are released on termination.
    const attempts = body.mode === 'steer' ? 1 : 6;
    for (let retry = 0; retry < attempts; retry++) {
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
      if (retry + 1 < attempts) await delay(100 * 2 ** retry);
    }
    throw new Error('External transcript was not acknowledged');
  }
  close() {
    this.closed = true;
  }
  async claim() {
    const result = await this.post({ acceptsLogin: true, mode: 'claim' });
    if (result.stopRequested || result.sourceSeq || result.finishReason || !result.topicId)
      throw new Error('External run is closed');
    return { attachments: result.attachments, login: result.login, topicId: result.topicId };
  }
  async steering(body: SteeringRequest) {
    const ack = await this.post(body);
    if (ack.stopRequested || ack.finishReason) return { message: null, steerable: false as const };
    return ack.steering ?? { message: null };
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
    let replace: Buffered['replace'];
    // Only the main reducer requests snapshot repair. Child events must not
    // contaminate the main reply or set the outcome of the entire process.
    if (!data.parentToolCallId && getEventScope(event).kind === 'main') {
      if (event.type === 'error') this.sawError = true;
      if (
        event.type === 'agent_runtime_end' &&
        ['interrupted', 'stopped', 'cancelled'].includes(String(data.finishReason))
      )
        this.interrupted = true;
      if (event.type === 'stream_start') {
        const id = typeof data.messageId === 'string' ? data.messageId : undefined;
        if (data.newStep && (id === undefined || id !== this.currentId)) {
          this.current = { text: '', reasoning: '' };
          this.lastSnapshot = { text: 0, reasoning: 0 };
          this.currentId = id;
        } else this.currentId ??= id;
      }
      const channel = data.chunkType;
      if (event.type === 'stream_chunk' && (channel === 'text' || channel === 'reasoning')) {
        const text = data[channel === 'text' ? 'content' : 'reasoning'];
        if (typeof text === 'string') {
          const previous = this.current[channel];
          const snapshot = isSequencedSnapshot(data);
          if (!snapshot) this.current[channel] += text;
          else if (Number(data.snapshotSeq) > this.lastSnapshot[channel]) {
            this.lastSnapshot[channel] = Number(data.snapshotSeq);
            if (data.snapshotMode === 'splice' && Number(data.snapshotOffset) > previous.length)
              throw new Error('Provider snapshot gap');
            const full = applyTextSnapshot(previous, {
              content: text,
              mode: data.snapshotMode as 'replace' | 'splice',
              offset: Number(data.snapshotOffset),
            });
            this.current[channel] = full;
            if (data.snapshotMode === 'splice') replace = { channel, text: full };
          }
        }
      }
    }
    const item = { event, sourceSeq: ++this.queued, eventKey: randomUUID() };
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (size > maxBatch) throw new Error('External event exceeds byte limit');
    if (this.bytes + size > maxBatch || this.buffer.length >= 64) await this.flush();
    this.buffer.push({ item, replace, size });
    this.bytes += size;
  }

  async flush() {
    let stagnant = 0;
    while (this.buffer.length) {
      // A replace can be much larger than the original splice. Repack every
      // retry using the current UTF-8 sizes, preserving source order and keys.
      const pending: EventItem[] = [];
      let bytes = 0;
      for (const { item, size } of this.buffer) {
        if (bytes + size > maxBatch) break;
        pending.push(item);
        bytes += size;
      }
      if (!pending.length) throw new Error('External event exceeds byte limit');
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
      for (const channel of new Set(result.resyncSnapshots)) {
        // One full prefix repairs the channel. Later edits are relative to
        // that prefix. A later gap will independently request another repair.
        const boundary = this.buffer.find((entry) => entry.replace?.channel === channel);
        if (!boundary?.replace) continue;
        const data = boundary.item.event.data!;
        data.snapshotMode = 'replace';
        delete data.snapshotOffset;
        data[channel === 'text' ? 'content' : 'reasoning'] = boundary.replace.text;
        boundary.replace = undefined;
        boundary.size = Buffer.byteLength(JSON.stringify(boundary.item)) + 1;
      }
    }
    this.bytes = 0;
  }
}
