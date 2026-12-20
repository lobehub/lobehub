import {
  type LoopAction,
  loopActionSchema,
  loopContextSchema,
  type LoopViewEvent,
  loopViewEventSchema,
  type LoopViewSnapshot,
} from '@lobechat/types';
import { z } from 'zod';

export type LoopView = LoopViewSnapshot & {
  lastCommand?: z.infer<typeof applied>;
  pendingCount?: number;
  progress?: ReadonlyMap<string, string>;
};

const history = z.object({
  historyRev: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
});
const restrictedHistory = history.pick({ historyRev: true });
const turn = z.object({ status: z.string().min(1) });
const applied = z.object({
  commandId: z.string().min(1),
  kind: z.string().min(1),
  seq: z.number().int().nonnegative(),
});
// A local path must be confirmed by the current owner's REST projection.
const streamAction = loopActionSchema.omit({ resourceVersion: true, workingDirectory: true });
const progress = z.object({
  actionId: z.string().optional(),
  message: z.string().optional(),
  percent: z.number().optional(),
});

const updateActions = (actions: LoopAction[], action: LoopAction) => {
  const existing = actions.find((item) => item.actionId === action.actionId);
  if (existing && existing.version >= action.version) return actions;
  return existing
    ? actions.map((item) => (item === existing ? action : item))
    : [...actions, action];
};

/** A projection is valid for exactly one authorized scope and one snapshot. */
export class LoopProjection {
  readonly #versions = new Map<string, number>();
  readonly #seen = new Set<string>();
  view: LoopView;

  constructor(snapshot: LoopViewSnapshot) {
    // A restricted socket may share an operation ID with the owner, never
    // their provider measurements, command queue or action arguments.
    this.view =
      snapshot.scope === 'owner'
        ? snapshot
        : {
            epoch: snapshot.epoch,
            generation: snapshot.generation,
            heteroType: snapshot.heteroType,
            historyRev: snapshot.historyRev,
            messageId: snapshot.messageId,
            operationId: snapshot.operationId,
            pendingActions: [],
            scope: snapshot.scope,
            status: snapshot.status,
            text: snapshot.text,
            turnId: snapshot.turnId,
            viewSeq: snapshot.viewSeq,
          };
  }

  /**
   * A parked turn can outlive the worker's stream cursor. Its owner read is
   * still authoritative for a directory that never crossed the socket. Match
   * the exact proposal without replacing newer text, progress or decisions.
   */
  confirmDirectories(snapshot: LoopViewSnapshot): boolean {
    const view = this.view;
    if (
      view.scope !== 'owner' ||
      snapshot.scope !== 'owner' ||
      snapshot.operationId !== view.operationId ||
      snapshot.turnId !== view.turnId ||
      snapshot.generation !== view.generation ||
      snapshot.epoch !== view.epoch ||
      snapshot.historyRev !== view.historyRev
    )
      return false;

    const confirmed = new Map(snapshot.pendingActions.map((item) => [item.actionId, item]));
    let changed = false;
    const pendingActions = view.pendingActions.map((action) => {
      if (
        action.executor !== 'device' ||
        action.status !== 'pending' ||
        (action.workingDirectory !== undefined && action.resourceVersion !== undefined)
      )
        return action;
      const item = confirmed.get(action.actionId);
      if (
        item?.workingDirectory === undefined ||
        (action.workingDirectory !== undefined &&
          (action.workingDirectory !== item.workingDirectory || !item.resourceVersion)) ||
        (action.resourceVersion !== undefined && action.resourceVersion !== item.resourceVersion) ||
        item.executor !== action.executor ||
        item.status !== action.status ||
        item.version !== action.version ||
        item.callId !== action.callId ||
        item.name !== action.name ||
        item.target !== action.target ||
        item.arguments !== action.arguments ||
        item.argsDigest !== action.argsDigest ||
        item.deadlineMs !== action.deadlineMs
      )
        return action;
      changed = true;
      return {
        ...action,
        ...(item.resourceVersion && { resourceVersion: item.resourceVersion }),
        workingDirectory: item.workingDirectory,
      };
    });
    if (changed) this.view = { ...view, pendingActions };
    return changed;
  }

  /** A false result asks the caller to replace the base with a fresh snapshot. */
  apply(event: LoopViewEvent): boolean {
    const view = this.view;
    if (event.turn !== view.turnId || event.scope !== view.scope) return false;
    if (
      event.generation < view.generation ||
      (event.generation === view.generation && event.epoch < view.epoch)
    )
      return true;
    if (event.generation !== view.generation || event.epoch !== view.epoch) return false;
    if (event.viewSeq <= view.viewSeq) return true;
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

  #patch(event: LoopViewEvent): Partial<LoopView> | undefined {
    if (
      this.view.scope !== 'owner' &&
      event.kind !== 'turn.updated' &&
      event.kind !== 'history.committed' &&
      event.kind !== 'result.available'
    )
      return {};
    switch (event.kind) {
      case 'action.updated': {
        const action = streamAction.safeParse(event.payload);
        if (!action.success) return;
        // A snapshot can be newer than this socket's first action frame.
        // A stale update must not clear the live progress label.
        const pendingActions = updateActions(this.view.pendingActions, action.data);
        if (pendingActions === this.view.pendingActions) return {};
        const next = new Map(this.view.progress);
        next.delete(action.data.actionId);
        return { pendingActions, progress: next };
      }
      case 'action.progress': {
        const info = progress.safeParse(event.payload);
        if (!info.success) return;
        const { actionId = event.entity, message, percent } = info.data;
        if (event.entity !== actionId) return;
        const action = this.view.pendingActions.find((item) => item.actionId === actionId);
        // Progress and durable results have independent version clocks.
        // Even a later progress event cannot reopen a settled action.
        if (action && !['pending', 'approved', 'claimed'].includes(action.status)) return {};
        const label = message ?? (percent === undefined ? '' : String(percent) + '%');
        return { progress: new Map(this.view.progress).set(actionId, label) };
      }
      case 'context.updated': {
        const context = loopContextSchema.safeParse(event.payload);
        return context.success ? { context: context.data } : undefined;
      }
      case 'command.applied': {
        const command = applied.safeParse(event.payload);
        if (!command.success) return;
        if (this.view.lastCommand && command.data.seq <= this.view.lastCommand.seq) return {};
        return {
          lastCommand: command.data,
          ...(command.data.kind === 'followUp' && { pendingFollowUp: true }),
        };
      }
      case 'history.committed': {
        const schema = this.view.scope === 'owner' ? history : restrictedHistory;
        const rev = schema.safeParse(event.payload);
        return rev.success && rev.data.historyRev >= this.view.historyRev ? rev.data : undefined;
      }
      case 'turn.updated': {
        const status = turn.safeParse(event.payload);
        return status.success ? status.data : undefined;
      }
      case 'result.available': {
        // Fetch the authorized result. The notification is not a tool receipt.
        return;
      }
    }
  }
}

export const parseLoopEvent = (raw: unknown): LoopViewEvent | undefined => {
  const parsed = loopViewEventSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
};
