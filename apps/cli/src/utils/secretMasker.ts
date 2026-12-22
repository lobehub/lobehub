import { redactSignedDownloads } from '@lobechat/heterogeneous-agents/protocol';
import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';

import type { IngestSink } from './BatchIngester';
import { CoalescingBatchIngester } from './CoalescingBatchIngester';

/** Names of the env variables whose values must not leave the device, comma separated. */
export const MASKED_ENV = 'LOBEHUB_MASKED_ENV';

const MARKER = '[redacted]';
/** Shorter values match ordinary text, so masking them would garble every reply. */
const MIN_LENGTH = 6;
/** Names the account a secret belongs to, not the secret: often an ordinary word. */
const PUBLIC_NAME = /(?:^|_)(?:USERNAME|CLIENT_ID|TENANT_ID)$/;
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
  private readonly longest: number;
  private readonly values: string[];

  constructor(values: string[]) {
    // Values also appear escaped, inside a tool call's JSON arguments. Longest first, so a value
    // that starts with another is replaced whole.
    this.values = [
      ...new Set(values.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)])),
    ]
      .filter((value) => value.length >= MIN_LENGTH)
      .sort((a, b) => b.length - a.length);
    this.longest = this.values[0]?.length ?? 0;
  }

  static fromEnv(env: Record<string, string | undefined>): SecretMasker | undefined {
    const values = (env[MASKED_ENV] ?? '')
      .split(',')
      .flatMap((name) => (PUBLIC_NAME.test(name) ? [] : env[name] || []));
    return values.length > 0 ? new SecretMasker(values) : undefined;
  }

  /** Every printed string in `value`, with the secrets and one cut off at its end replaced. */
  mask<T>(value: T): T {
    if (typeof value === 'string')
      return redactSignedDownloads(this.maskText(value), MARKER) as unknown as T;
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
    const { held, ready } = this.scan(text);
    this.held = held ? { event, kind, text: held } : undefined;
    return ready ? [...before, this.withText(event, kind, ready)] : before;
  }

  /** Streamed text still waiting, once nothing can complete it. */
  flush(): AgentStreamEvent[] {
    const { held } = this;
    this.held = undefined;
    return held ? [this.withText(held.event, held.kind, this.maskText(held.text))] : [];
  }

  private withText(event: AgentStreamEvent, kind: DeltaKind, text: string): AgentStreamEvent {
    return { ...event, data: { ...event.data, [FIELD[kind]]: text } };
  }

  /** Text nothing follows. More than half of a value at its end already gives the secret away. */
  private maskText(text: string): string {
    const { held, ready } = this.scan(text);
    if (!held) return ready;
    if (this.values.some((value) => value.startsWith(held) && held.length * 2 > value.length))
      return ready + MARKER;
    // Not a secret after all, but it can still hold a whole shorter one.
    return ready + this.replace(held);
  }

  private replace(text: string) {
    let result = text;
    for (const value of this.values) result = result.replaceAll(value, MARKER);
    return result;
  }

  /** Replaces whole secrets, and holds back an end of `text` that a longer one may start with. */
  private scan(text: string): { held: string; ready: string } {
    let ready = '';
    let index = 0;
    while (index < text.length) {
      const next = this.values.reduce((nearest, value) => {
        const found = text.indexOf(value, index);
        return found !== -1 && found < nearest ? found : nearest;
      }, text.length);
      // Only the end of the text can be the start of something longer than what is there.
      for (let at = Math.max(index, text.length - this.longest + 1); at <= next; at++) {
        const rest = text.slice(at);
        if (rest && this.values.some((value) => value !== rest && value.startsWith(rest)))
          return { held: rest, ready: ready + text.slice(index, at) };
      }
      if (next === text.length) return { held: '', ready: ready + text.slice(index) };
      const match = this.values.find((value) => text.startsWith(value, next))!;
      ready += text.slice(index, next) + MARKER;
      index = next + match.length;
    }
    return { held: '', ready };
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
