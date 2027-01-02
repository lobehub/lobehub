import type { LobeChatPluginApi } from '@lobechat/types';
import { RELATIONSHIPS } from '@lobechat/types';
import type { JSONSchema7 } from 'json-schema';

import { MemoryApiName } from '../types';
import { searchMemoryTimeIntentSchema } from './schemas';

export const readApis: LobeChatPluginApi[] = [
  {
    description:
      'Retrieve memories using one or more search queries plus optional filters for categories, tags, labels, relationships, and time range. Context memories (ongoing projects, situations, environments) may be left out of default searches depending on the memory effort setting; to be sure to get them, include "context" in layers or set topK.contexts.',
    // One reply once ran 500 searches, each with a rephrased query, and
    // never answered. 20 leaves room for a multi-part question searched one
    // intent at a time; past it the model is told to answer with what it has.
    maxCallsPerOperation: 20,
    name: MemoryApiName.searchUserMemory,
    parameters: {
      additionalProperties: false,
      properties: {
        categories: {
          description: 'Optional memory categories to constrain retrieval.',
          items: { type: 'string' },
          type: 'array',
        },
        labels: {
          description: 'Optional extracted labels to constrain retrieval.',
          items: { type: 'string' },
          type: 'array',
        },
        layers: {
          description:
            'Optional memory layers to search. Must be an array even for one layer, for example ["preference"]. Include "context" to make sure context memories are searched (default searches may skip them).',
          items: {
            enum: ['activity', 'context', 'identity', 'preference'],
            type: 'string',
          },
          type: 'array',
        },
        queries: {
          description: 'One or more search queries to retrieve relevant memories.',
          items: { type: 'string' },
          type: 'array',
        },
        relationships: {
          description: 'Optional identity relationships to constrain retrieval.',
          items: { enum: RELATIONSHIPS, type: 'string' },
          type: 'array',
        },
        status: {
          description: 'Optional status values for activity or context memories.',
          items: { type: 'string' },
          type: 'array',
        },
        tags: {
          description: 'Optional user or system tags to constrain retrieval.',
          items: { type: 'string' },
          type: 'array',
        },
        timeIntent: searchMemoryTimeIntentSchema,
        timeRange: {
          additionalProperties: false,
          description:
            'Optional exact time range filter applied to the selected field. Use this when you already know precise boundaries; otherwise prefer timeIntent.',
          properties: {
            end: { format: 'date-time', type: 'string' },
            field: {
              enum: ['capturedAt', 'createdAt', 'endsAt', 'episodicDate', 'startsAt', 'updatedAt'],
              type: 'string',
            },
            start: { format: 'date-time', type: 'string' },
          },
          type: 'object',
        },
        topK: {
          additionalProperties: false,
          description:
            'Optional limits on number of memories to return per layer. Limits are capped by the memory effort level; a positive contexts value opts in to context memories.',
          properties: {
            activities: { minimum: 0, type: 'integer' },
            contexts: { minimum: 0, type: 'integer' },
            identities: { minimum: 0, type: 'integer' },
            preferences: { minimum: 0, type: 'integer' },
          },
          type: 'object',
        },
        types: {
          description: 'Optional memory types to constrain retrieval.',
          items: { type: 'string' },
          type: 'array',
        },
      },
      type: 'object',
    } satisfies JSONSchema7,
  },
  {
    description:
      'List stored user memories in a specific layer with pagination, without requiring keywords or memoryEffort topK caps. Use this to browse, audit, or clean up obsolete memories across a layer, then pass each item id="..." to update*Memory or remove*Memory.',
    maxCallsPerOperation: 20,
    name: MemoryApiName.listUserMemories,
    parameters: {
      additionalProperties: false,
      properties: {
        categories: {
          description: 'Optional memory categories to filter listed items.',
          items: { type: 'string' },
          type: 'array',
        },
        layer: {
          description: 'Memory layer to list.',
          enum: ['activity', 'context', 'identity', 'preference'],
          type: 'string',
        },
        order: {
          description:
            'Sort direction: "desc" (default, newest/highest first) or "asc" (oldest/lowest first).',
          enum: ['asc', 'desc'],
          type: 'string',
        },
        page: {
          description: '1-based page number. Defaults to 1.',
          minimum: 1,
          type: 'integer',
        },
        pageSize: {
          description: 'Number of memories per page (1-50). Defaults to 20.',
          maximum: 50,
          minimum: 1,
          type: 'integer',
        },
        q: {
          description: 'Optional keyword filter within the selected layer.',
          type: 'string',
        },
        sort: {
          description:
            'Optional sort field: capturedAt (default, all layers), scoreImpact / scoreUrgency (context), scorePriority (preference), startsAt (activity).',
          enum: ['capturedAt', 'scoreImpact', 'scorePriority', 'scoreUrgency', 'startsAt'],
          type: 'string',
        },
        status: {
          description: 'Optional status filter for activity or context memories.',
          items: { type: 'string' },
          type: 'array',
        },
        tags: {
          description: 'Optional tag filter.',
          items: { type: 'string' },
          type: 'array',
        },
        types: {
          description: 'Optional layer-specific type filter.',
          items: { type: 'string' },
          type: 'array',
        },
      },
      required: ['layer'],
      type: 'object',
    } satisfies JSONSchema7,
  },
  {
    description:
      'List existing taxonomy options such as categories, tags, labels, statuses, roles, and relationships so memory retrieval and extraction can use the current vocabulary.',
    name: MemoryApiName.queryTaxonomyOptions,
    parameters: {
      additionalProperties: false,
      properties: {
        include: {
          description:
            'Select which taxonomy buckets to return. Must be an array even for one bucket.',
          items: {
            enum: ['categories', 'labels', 'relationships', 'roles', 'statuses', 'tags', 'types'],
            type: 'string',
          },
          type: 'array',
        },
        layers: {
          description:
            'Optional memory layers to scope the taxonomy lookup. Must be an array even for one layer.',
          items: {
            enum: ['activity', 'context', 'identity', 'preference'],
            type: 'string',
          },
          type: 'array',
        },
        limit: {
          description: 'Maximum number of options to return for each bucket.',
          minimum: 1,
          type: 'integer',
        },
        q: {
          description: 'Optional keyword used to filter taxonomy options.',
          type: 'string',
        },
      },
      type: 'object',
    } satisfies JSONSchema7,
  },
];
