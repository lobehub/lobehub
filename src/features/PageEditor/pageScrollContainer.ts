import { createContext, type RefObject, useContext } from 'react';

/** The page body's scrolling viewport, for a virtualized body to measure against. */
export const PageScrollContainerContext = createContext<RefObject<HTMLDivElement | null> | null>(
  null,
);

export const usePageScrollContainer = () => useContext(PageScrollContainerContext);
