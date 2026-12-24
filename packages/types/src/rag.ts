import { z } from 'zod';

import type { ChatSemanticSearchChunk } from './chunk';

/** Most chunks a single semantic search returns */
export const MAX_SEMANTIC_SEARCH_TOP_K = 100;

/** Clamp a requested topK into `[1, MAX_SEMANTIC_SEARCH_TOP_K]` */
export const clampSemanticSearchTopK = (topK: number, fallback: number): number => {
  if (!Number.isFinite(topK)) return fallback;
  return Math.min(Math.max(Math.trunc(topK), 1), MAX_SEMANTIC_SEARCH_TOP_K);
};

export const SemanticSearchSchema = z.object({
  /** Also search this agent's own library, if it has one. */
  agentId: z.string().optional(),
  fileIds: z.array(z.string()).optional(),
  knowledgeIds: z.array(z.string()).optional(),
  toolMessageId: z.string().optional(),
  query: z.string(),
  topK: z
    .number()
    .finite()
    .transform((topK) => clampSemanticSearchTopK(topK, MAX_SEMANTIC_SEARCH_TOP_K))
    .optional(),
});

export type SemanticSearchSchemaType = z.infer<typeof SemanticSearchSchema>;

export type MessageSemanticSearchChunk = Pick<ChatSemanticSearchChunk, 'id' | 'similarity'>;

export interface FileSearchResult {
  fileId: string;
  fileName: string;
  /** Location in its library (`okx/spot/rest.md`). Absent at the root. */
  path?: string;
  relevanceScore: number;
  topChunks: Array<{
    id: string;
    similarity: number;
    text: string;
  }>;
}
