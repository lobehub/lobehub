import { type TurnViewEvent, turnViewEventSchema, type TurnViewSnapshot } from '@lobechat/types';
import { z } from 'zod';

const history = z.object({ historyRev: z.number().int().nonnegative() });
const turn = z.object({ openCalls: z.array(z.string()).optional(), status: z.string().min(1) });

/**
 * How far a view is within its epoch. The worker that has a turn numbers its
 * changes. A turn that waits or has ended runs nowhere, so its view has no
 * number, and it is past everything that epoch showed.
 */
export const viewPosition = ({ status, viewSeq }: TurnViewSnapshot) =>
  viewSeq === 0 && status !== 'running' ? Infinity : viewSeq;

/** A projection is valid for exactly one authorized scope and one snapshot. */
export class TurnProjection {
  readonly #versions = new Map<string, number>();
  readonly #seen = new Set<string>();
  #announced: string[] = [];
  view: TurnViewSnapshot;

  constructor(snapshot: TurnViewSnapshot) {
    // A restricted socket may share an operation ID with the owner, never
    // their model, their calls or the identity of their request.
    const { llmCallId: _llmCallId, model: _model, provider: _provider, ...shared } = snapshot;
    this.view = snapshot.scope === 'owner' ? snapshot : { ...shared, openCalls: [] };
  }

  /** The calls a window may run that this view does not have, by dispatch ID. */
  get unknownCalls(): string[] {
    return this.#announced.filter(
      (id) => !this.view.openCalls.some(({ dispatchId }) => dispatchId === id),
    );
  }

  /** A false result asks the caller to replace the base with a fresh snapshot. */
  apply(event: TurnViewEvent): boolean {
    const view = this.view;
    if (event.turn !== view.turnId || event.scope !== view.scope) return false;
    if (
      event.generation < view.generation ||
      (event.generation === view.generation && event.epoch < view.epoch)
    )
      return true;
    if (event.generation !== view.generation || event.epoch !== view.epoch) return false;
    if (event.viewSeq <= viewPosition(view)) return true;
    if (event.baseRev !== view.historyRev || event.viewSeq !== view.viewSeq + 1) return false;

    const versionKey = event.kind + '/' + event.entity;
    const duplicate =
      this.#seen.has(event.eventId) ||
      (this.#versions.get(versionKey) ?? -1) >= event.entityVersion;
    if (!duplicate) {
      const next = this.#patch(event);
      if (!next) return false;
      this.#seen.add(event.eventId);
      if (this.#seen.size > 256) this.#seen.delete(this.#seen.values().next().value!);
      this.#versions.set(versionKey, event.entityVersion);
      this.view = { ...view, ...next, viewSeq: event.viewSeq };
    } else {
      this.view = { ...view, viewSeq: event.viewSeq };
    }
    return true;
  }

  #patch(event: TurnViewEvent): Partial<TurnViewSnapshot> | undefined {
    switch (event.kind) {
      case 'history.committed': {
        const rev = history.safeParse(event.payload);
        return rev.success && rev.data.historyRev >= this.view.historyRev ? rev.data : undefined;
      }
      case 'turn.updated': {
        const update = turn.safeParse(event.payload);
        if (!update.success) return;
        this.#announced = update.data.openCalls ?? [];
        return { status: update.data.status };
      }
      case 'result.available': {
        // Fetch the authorized result. The notification does not carry it.
        return;
      }
    }
  }
}

export const parseTurnEvent = (raw: unknown): TurnViewEvent | undefined => {
  const parsed = turnViewEventSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
};
