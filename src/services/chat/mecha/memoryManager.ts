import { type UserMemoryData } from '@lobechat/context-engine';

import { getUserMemoryStoreState } from '@/store/userMemory';

type UserMemoryPersona = UserMemoryData['persona'];

/**
 * Resolves user persona from user memory store
 */
export const resolveUserPersona = (): UserMemoryPersona | undefined => {
  const memoryState = getUserMemoryStoreState();
  const persona = memoryState.persona;

  if (!persona?.content && !persona?.summary) return undefined;

  return {
    narrative: persona.content,
    tagline: persona.summary,
  };
};
