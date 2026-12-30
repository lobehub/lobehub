import { createContext, useContext } from 'react';

export const PageFindContext = createContext<(() => void) | null>(null);

export const useOpenPageFind = () => useContext(PageFindContext);
