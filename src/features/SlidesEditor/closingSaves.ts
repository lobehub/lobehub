import type { DeckSaver } from './deckSaver';

/** Editors that were closed while their last changes were still on the way. */
const closing = new Map<DeckSaver, Promise<void>>();

const guard = (event: BeforeUnloadEvent) => event.preventDefault();

const retry = () => {
  for (const saver of closing.keys()) void saver.flush();
};

const track = (saver: DeckSaver, done: Promise<void>) => {
  if (closing.size === 0) {
    globalThis.addEventListener('beforeunload', guard);
    globalThis.addEventListener('online', retry);
  }
  closing.set(saver, done);
};

const untrack = (saver: DeckSaver) => {
  if (!closing.delete(saver) || closing.size > 0) return;
  globalThis.removeEventListener('beforeunload', guard);
  globalThis.removeEventListener('online', retry);
};

/** `retrying`: it is sent again on its own. `stopped`: it never will be. */
export type ClosingSaveFailure = 'retrying' | 'stopped';

/**
 * See the changes of a closed editor through: the tab asks before it closes
 * until they are stored, and `onFailed` tells the user when they are not.
 */
export const finishSaving = (
  saver: DeckSaver,
  onFailed: (failure: ClosingSaveFailure) => void,
): Promise<void> => {
  const known = closing.get(saver);
  if (known) return known;

  let told: ClosingSaveFailure | undefined;
  const check = () => {
    const failure = saver.getFailure();
    if (!failure) return;
    if (told !== failure) onFailed(failure);
    told = failure;
    if (failure === 'stopped') untrack(saver);
  };

  const unsubscribe = saver.subscribe(() => {
    if (saver.getStatus() === 'saved') {
      unsubscribe();
      untrack(saver);
    } else check();
  });
  const done = saver.settle().then(() => {
    if (saver.hasUnsavedChanges()) return check();
    unsubscribe();
    untrack(saver);
  });
  track(saver, done);
  return done;
};

/**
 * Wait for closed editors before a deck opens again, or it would open without
 * their last changes. Resolves to whether there were any.
 */
export const waitForClosingSaves = async (timeoutMs = 8000): Promise<boolean> => {
  if (closing.size === 0) return false;
  let timer: ReturnType<typeof setTimeout>;
  await Promise.race([
    Promise.allSettled(closing.values()),
    new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs))),
  ]);
  clearTimeout(timer!);
  return true;
};
