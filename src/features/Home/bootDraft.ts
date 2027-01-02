import { useSyncExternalStore } from 'react';

import { isWorkspaceSlugCandidatePath } from '@/features/Workspace/useWorkspaceUrlSync';

// Text typed into the boot composer while the workspace context resolves.
// Memory only: Home reads it on mount and clears it, and a sign-out drops it.
let draft = '';
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

export const setBootDraft = (value: string) => {
  if (value === draft) return;
  draft = value;
  emit();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Side-effect free so a StrictMode double render reads the same text. */
export const readBootDraft = () => draft;

export const useBootDraft = () => useSyncExternalStore(subscribe, readBootDraft, readBootDraft);

/** `/` and `/{workspaceSlug}` render Home; nested routes do not. */
export const isHomePathname = (pathname: string): boolean => {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  if (trimmed === '/') return true;
  return !trimmed.slice(1).includes('/') && isWorkspaceSlugCandidatePath(trimmed);
};
