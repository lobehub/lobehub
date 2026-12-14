import { z } from 'zod';

import { MemoryTypeSchema } from './common';

/**
 * Experience extraction is retired, so these shapes never come out of the extraction pipeline.
 * They stay because the `addExperienceMemory` tool and the REST route still accept them, and
 * `user_memories_experiences` rows stay readable.
 */

/**
 * Experience-specific fields
 */
export const WithExperienceSchema = z.object({
  action: z.string().describe('Narrative describing actions taken or behaviors exhibited'),
  keyLearning: z.string().describe('Narrative describing key insights or lessons learned'),
  knowledgeValueScore: z
    .number()
    .min(0)
    .max(1)
    .describe('Numeric score (0-1) describing how reusable and shareable this experience is'),
  labels: z.array(z.string()).describe('Model generated tags that summarize the experience facets'),
  possibleOutcome: z.string().describe('Narrative describing potential outcomes or learnings'),
  problemSolvingScore: z
    .number()
    .min(0)
    .max(1)
    .describe('Numeric score (0-1) describing how effectively the problem was solved'),
  reasoning: z.string().describe('Narrative describing the thought process or motivations'),
  scoreConfidence: z
    .number()
    .min(0)
    .max(1)
    .describe('Numeric score (0-1 (0% to 100%)) describing confidence in the experience details'),
  situation: z.string().describe('Narrative describing the situation or event'),
  type: z.string().describe('Type of experience being recorded'),
});

/**
 * Single experience memory item
 */
export const ExperienceMemoryItemSchema = z.object({
  details: z.string().describe('Detailed information; use an empty string when none is needed'),
  memoryCategory: z.string().describe('Memory category'),
  memoryType: MemoryTypeSchema.describe('Memory type'),
  sourceIds: z
    .array(z.string())
    .nullable()
    .default(() => [])
    .describe('Stable source message ids that support this memory'),
  summary: z.string().describe('Concise overview of this specific memory'),
  tags: z.array(z.string()).describe('Model generated tags that summarize the experience facets'),
  title: z.string().describe('Brief descriptive title'),
  withExperience: WithExperienceSchema,
});

export type WithExperience = z.infer<typeof WithExperienceSchema>;
export type ExperienceMemoryItem = z.infer<typeof ExperienceMemoryItemSchema>;
