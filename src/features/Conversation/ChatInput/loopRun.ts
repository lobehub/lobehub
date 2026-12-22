import { PLUGIN_SCHEMA_SEPARATOR } from '@lobechat/const';
import type { LoopAction } from '@lobechat/types';
import { nanoid } from 'nanoid';
import { useEffect, useState } from 'react';

import type { PendingLoopAction } from '@/services/agentLoop';
import type { ChatStore } from '@/store/chat/store';

/** The target is already visible next to the name. Keep other namespaces intact. */
export const actionLabel = ({ name, target }: Pick<LoopAction, 'name' | 'target'>) => {
  const prefix = target + PLUGIN_SCHEMA_SEPARATOR;
  return target && name.startsWith(prefix) ? name.slice(prefix.length) || name : name;
};

export const requiresAction = (a: LoopAction) =>
  a.status === 'pending' || (a.status === 'claimed' && a.inputRequired === true);

export const isLocalDeviceAction = (action: LoopAction) =>
  action.executor === 'device' &&
  action.name.startsWith('lobe-local-system' + PLUGIN_SCHEMA_SEPARATOR);

export const requiresFileVersion = (action: LoopAction) =>
  isLocalDeviceAction(action) &&
  ['writeFile', 'editFile', 'moveFiles'].includes(action.name.split(PLUGIN_SCHEMA_SEPARATOR)[1]);

const mayRequestInput = (a: LoopAction) =>
  a.status === 'claimed' && !a.inputRequired && (a.executor === 'mcp' || a.executor === 'code');

/** A remote MCP task or code invocation can ask a new question without a new
 * action id. Refresh the private projection only while that tool is working,
 * visible and before its deadline. Awaiting user input needs no timer. */
export function useWorkingToolRefresh(actions: LoopAction[], refresh?: () => void) {
  const waiting = new Set(actions.filter(requiresAction).map((item) => item.parentActionId));
  // The socket never supplies a device path. Read it from the authorized
  // snapshot and stop refreshing as soon as that action version is confirmed.
  const needsDirectory = (item: LoopAction) =>
    item.status === 'pending' &&
    isLocalDeviceAction(item) &&
    (item.workingDirectory === undefined ||
      (requiresFileVersion(item) && !!item.workingDirectory && !item.resourceVersion));
  const checking = actions.some(needsDirectory);
  const deadline = actions.reduce(
    (latest, item) =>
      needsDirectory(item) || (mayRequestInput(item) && !waiting.has(item.actionId))
        ? Math.max(latest, item.deadlineMs)
        : latest,
    0,
  );
  useEffect(() => {
    if (!refresh || deadline <= Date.now()) return;
    let delay = 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden' || Date.now() + delay >= deadline) return;
      timer = setTimeout(() => {
        if (document.visibilityState === 'hidden' || Date.now() >= deadline) return;
        refresh();
        delay = Math.min(15_000, delay * 2);
        schedule();
      }, delay);
    };
    const visibility = () => {
      if (document.visibilityState !== 'hidden' && Date.now() < deadline) refresh();
      schedule();
    };
    if (checking) visibility();
    else schedule();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [checking, deadline, refresh]);
}

/** A parked turn has no open socket. Remove expired cards and their container
 * without polling or keeping a per-card timer alive after navigating away. */
export const useLiveActions = (actions?: LoopAction[]) => {
  const [now, setNow] = useState(Date.now);
  let next = Infinity;
  const live = (actions ?? []).filter((action) => {
    if (!requiresAction(action) && !mayRequestInput(action))
      return action.status === 'approved' || action.status === 'claimed';
    if (action.deadlineMs <= now) return false;
    next = Math.min(next, action.deadlineMs);
    return true;
  });
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const delay = Math.min(2_147_483_647, Math.max(0, next - Date.now()));
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [next, now]);
  return live;
};

export const loopForTopic = (
  state: Pick<ChatStore, 'gatewayConnections'>,
  topicId?: string | null,
  threadId?: string | null,
) => {
  if (!topicId) return;
  for (const connection of Object.values(state.gatewayConnections ?? {})) {
    const loop = connection.getLoop?.();
    if (loop?.topicId === topicId && (loop.threadId ?? null) === (threadId ?? null)) return loop;
  }
};

// A decision can come from another window. MCP and code actions can finish
// after a round of input, while claimed. An in-place update is not a handoff.
export const reconcileApprovals = (
  before: PendingLoopAction[] | undefined,
  after: PendingLoopAction[] | undefined,
  active?: string,
) => {
  const resolved = new Set<string>();
  // An incomplete page cannot confirm a decision or replace a trusted snapshot.
  if (!Array.isArray(after)) return { next: before, resolved };
  const remaining = new Set(after.map(({ action }) => action.actionId));
  for (const { action, operationId } of before ?? []) {
    if (
      operationId !== active &&
      (requiresAction(action) || mayRequestInput(action)) &&
      action.deadlineMs > Date.now() &&
      !remaining.has(action.actionId)
    )
      resolved.add(operationId);
  }
  return { next: after, resolved };
};

type Subscription = NonNullable<ReturnType<typeof loopForTopic>>;
const pending = new WeakMap<Subscription, { key: string; commandId: string }>();

/** Preserve the identity if the user retries a draft after an uncertain response. */
export const sendLoopText = async (
  loop: Subscription,
  kind: 'followUp' | 'steer',
  text: string,
) => {
  const view = loop.getSnapshot();
  if (!view || view.scope !== 'owner' || view.heteroType) return false;
  const key = JSON.stringify([view.turnId, view.generation, kind, text]);
  const previous = pending.get(loop);
  const command = previous?.key === key ? previous : { commandId: nanoid(), key };
  pending.set(loop, command);
  await loop.client.command(view.turnId, {
    commandId: command.commandId,
    generation: view.generation,
    kind,
    text,
  });
  if (pending.get(loop) === command) pending.delete(loop);
  loop.refresh();
  return true;
};
