import { createContext } from 'react';

/** Scoped to the conversation that owns the composer; a nested composer can have a different topic. */
export const LoopContextTrigger = createContext<(() => void) | undefined>(undefined);
