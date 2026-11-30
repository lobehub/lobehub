'use client';

import { createContext, use } from 'react';
import type { SWRResponse } from 'swr';
import type { StoreApi, UseBoundStore } from 'zustand';

import { type ImageGenerationTopic } from '@/types/generation';

export interface GenerationTopicStoreSlice {
  activeGenerationTopicId: string | null;
  generationTopics: ImageGenerationTopic[];
  loadingGenerationTopicIds: string[];
  openNewGenerationTopic: () => void;
  removeGenerationTopic: (id: string) => Promise<void>;
  setGenerationTopicVisibility: (id: string, visibility: 'private' | 'public') => Promise<void>;
  setNewGenerationTopicVisibility: (visibility: 'private' | 'public') => void;
  switchGenerationTopic: (topicId: string) => void;
  useFetchGenerationTopics: (enabled: boolean) => SWRResponse<ImageGenerationTopic[]>;
}

export interface GenerationTopicContextValue {
  /** i18n namespace */
  namespace: 'image' | 'music' | 'video';
  useStore: UseBoundStore<StoreApi<GenerationTopicStoreSlice>>;
}

const GenerationTopicContext = createContext<GenerationTopicContextValue | null>(null);

export const useGenerationTopicContext = () => {
  const ctx = use(GenerationTopicContext);
  if (!ctx) {
    throw new Error('useGenerationTopicContext must be used within GenerationTopicStoreProvider');
  }
  return ctx;
};

export const useIsActiveGenerationTopic = (id: string) => {
  const { useStore } = useGenerationTopicContext();
  return useStore((s) => s.activeGenerationTopicId === id);
};

export const GenerationTopicStoreProvider = GenerationTopicContext.Provider;
