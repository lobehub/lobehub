import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';

import type { IngestSink } from './BatchIngester';
import { CoalescingBatchIngester } from './CoalescingBatchIngester';
import { SecretText, secretValuesOf } from './secretText';

/** What the pipeline matches events and tools by; never anything an agent printed. */
const STRUCTURAL = new Set(['apiName', 'id', 'identifier', 'operationId', 'toolCallId', 'type']);

type DeltaKind = 'reasoning' | 'text';

const FIELD = { reasoning: 'reasoning', text: 'content' } as const;

/** The main agent's streamed text, which can split one value across events. */
const deltaKind = ({ data, type }: AgentStreamEvent): DeltaKind | undefined => {
  if (type !== 'stream_chunk' || data?.subagent) return;
  if (data.chunkType === 'text' && typeof data.content === 'string') return 'text';
  if (data.chunkType === 'reasoning' && typeof data.reasoning === 'string') return 'reasoning';
};

/** Events that land anywhere in the main agent's text without ending or splitting it. */
const isAside = ({ data, type }: AgentStreamEvent) =>
  !!data?.subagent ||
  data?.phase === 'operation_heartbeat' ||
  type === 'background_task' ||
  type.startsWith('agent_intervention_');

export class SecretMasker {
  private held: { event: AgentStreamEvent; kind: DeltaKind; text: string } | undefined;
  private readonly secrets: SecretText;

  constructor(values: string[]) {
    this.secrets = new SecretText(values);
  }

  static fromEnv(env: Record<string, string | undefined>): SecretMasker | undefined {
    const values = secretValuesOf(env);
    return values.length > 0 ? new SecretMasker(values) : undefined;
  }

  /** Every printed string in `value`, with the secrets and one cut off at its end replaced. */
  mask<T>(value: T): T {
    if (typeof value === 'string') return this.secrets.mask(value) as unknown as T;
    if (Array.isArray(value)) return value.map((item) => this.mask(item)) as unknown as T;
    if (value !== null && typeof value === 'object' && !(value instanceof Date))
      return Object.fromEntries(
        Object.entries(value).map(([name, item]) => [
          name,
          STRUCTURAL.has(name) && typeof item === 'string' ? item : this.mask(item),
        ]),
      ) as T;
    return value;
  }

  /** What to send for `event`: streamed text that may still become a secret waits for the rest. */
  push(event: AgentStreamEvent): AgentStreamEvent[] {
    const kind = deltaKind(event);
    if (!kind) {
      const masked = { ...event, data: this.mask(event.data) };
      return isAside(event) ? [masked] : [...this.flush(), masked];
    }

    const before = this.held && this.held.kind !== kind ? this.flush() : [];
    const text = (this.held?.text ?? '') + event.data[FIELD[kind]];
    const { held, ready } = this.secrets.scan(text);
    this.held = held ? { event, kind, text: held } : undefined;
    return ready ? [...before, this.withText(event, kind, ready)] : before;
  }

  /** Streamed text still waiting, once nothing can complete it. */
  flush(): AgentStreamEvent[] {
    const { held } = this;
    this.held = undefined;
    return held ? [this.withText(held.event, held.kind, this.secrets.mask(held.text))] : [];
  }

  private withText(event: AgentStreamEvent, kind: DeltaKind, text: string): AgentStreamEvent {
    return { ...event, data: { ...event.data, [FIELD[kind]]: text } };
  }
}

/** The server ingester of a run that holds credentials: their values never reach the server. */
export class MaskingBatchIngester extends CoalescingBatchIngester {
  constructor(
    private readonly masker: SecretMasker,
    sink: IngestSink,
    onFatal?: (error: Error) => void,
  ) {
    super(sink, onFatal);
  }

  override push(event: AgentStreamEvent): void {
    for (const masked of this.masker.push(event)) super.push(masked);
  }

  override async drain(): Promise<void> {
    for (const masked of this.masker.flush()) super.push(masked);
    await super.drain();
  }
}
