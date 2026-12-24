import { useSyncExternalStore } from 'react';

import { getCacheScope } from '@/libs/swr/useCacheScope';

/**
 * Arguments the user edited on an approval card, by tool message id. Only that
 * card's own approval sends them.
 *
 * They outlive the card: a failed approval mounts it again, and a reload must
 * not drop what the user typed. So they are backed up in localStorage, split by
 * account and workspace, and read synchronously: editors take their initial
 * value once, on the first render.
 */
type StagedToolArguments = Record<string, Record<string, unknown> | undefined>;

interface StoredEntry {
  args: Record<string, unknown>;
  updatedAt: number;
}

const STORAGE_PREFIX = 'lobechat:staged-tool-arguments:v1:';
const MAX_ENTRIES = 50;

const listeners = new Set<() => void>();
let current: { scope: string; staged: StagedToolArguments } | undefined;

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const readStorage = (scope: string): Record<string, StoredEntry> => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_PREFIX + scope) ?? '{}');
    if (!isObject(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (item): item is [string, StoredEntry] =>
          isObject(item[1]) && isObject(item[1].args) && typeof item[1].updatedAt === 'number',
      ),
    );
  } catch {
    return {};
  }
};

const writeStorage = (scope: string, entries: Record<string, StoredEntry>): void => {
  const kept = Object.entries(entries)
    .sort(([, left], [, right]) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_ENTRIES);
  try {
    if (kept.length === 0) localStorage.removeItem(STORAGE_PREFIX + scope);
    else localStorage.setItem(STORAGE_PREFIX + scope, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full or blocked: the edit still lives in memory until a reload.
  }
};

export const getStagedToolArguments = (): StagedToolArguments => {
  const scope = getCacheScope();
  if (current?.scope !== scope) {
    const entries = Object.entries(readStorage(scope));
    current = { scope, staged: Object.fromEntries(entries.map(([id, { args }]) => [id, args])) };
  }
  return current.staged;
};

const update = (toolMessageIds: readonly string[], args?: Record<string, unknown>): void => {
  const scope = getCacheScope();
  const staged = { ...getStagedToolArguments() };
  // Read again: another tab may have saved edits of other cards since.
  const entries = readStorage(scope);
  for (const id of toolMessageIds) {
    delete staged[id];
    delete entries[id];
    if (args) {
      staged[id] = args;
      entries[id] = { args, updatedAt: Date.now() };
    }
  }
  current = { scope, staged };
  writeStorage(scope, entries);
  for (const listener of listeners) listener();
};

/** Keep the arguments edited on a card; without `args`, go back to the original ones. */
export const stageToolArguments = (toolMessageId: string, args?: Record<string, unknown>): void =>
  update([toolMessageId], args);

/** Drop the edits of cards whose decision has landed. */
export const discardStagedToolArguments = (toolMessageIds: readonly string[]): void => {
  const staged = getStagedToolArguments();
  const edited = toolMessageIds.filter((id) => staged[id]);
  if (edited.length > 0) update(edited);
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useStagedToolArguments = (): StagedToolArguments =>
  useSyncExternalStore(subscribe, getStagedToolArguments, getStagedToolArguments);
