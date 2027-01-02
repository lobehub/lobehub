import { createContext, use } from 'react';

/**
 * Puts text into the input of the conversation the document is open beside; false when that
 * conversation has no input to take it. Null where a document opens without a conversation
 * beside it, so comments there are not offered to an agent.
 */
export type HandoffTarget = (text: string) => boolean;

export const HandoffTargetContext = createContext<HandoffTarget | null>(null);

export const useHandoffTarget = () => use(HandoffTargetContext);
