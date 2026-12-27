import { createContext, use } from 'react';

/**
 * Puts text into the input of the conversation the document is open beside; false when that
 * conversation has no input to take it. Null where a document opens without a conversation
 * beside it, so annotating is not offered there.
 */
export type AnnotationTarget = (text: string) => boolean;

export const AnnotationTargetContext = createContext<AnnotationTarget | null>(null);

export const useAnnotationTarget = () => use(AnnotationTargetContext);
