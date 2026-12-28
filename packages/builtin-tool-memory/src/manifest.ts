import type { BuiltinToolManifest } from '@lobechat/types';
import {
  ACTIVITY_TYPES,
  CONTEXT_OBJECT_TYPES,
  CONTEXT_STATUS,
  CONTEXT_SUBJECT_TYPES,
  IDENTITY_TYPES,
  MEMORY_TYPES,
  MERGE_STRATEGIES,
  RELATIONSHIPS,
} from '@lobechat/types';
import type { JSONSchema7 } from 'json-schema';

import { systemPrompt } from './systemRole';
import { MemoryApiName } from './types';

export const MemoryIdentifier = 'lobe-user-memory';

const timeIntentSelectorEnum = [
  'today',
  'yesterday',
  'currentWeek',
  'lastWeek',
  'lastWeekend',
  'lastWeekdays',
  'currentMonth',
  'lastMonth',
  'currentYear',
  'lastYear',
  'day',
  'month',
  'year',
  'relativeDay',
  'range',
] as const;

const searchMemoryTimeIntentInnerSchema: JSONSchema7 = {
  additionalProperties: false,
  properties: {
    anchor: {
      description: 'When nested as a relativeDay anchor, only "today" or "yesterday" is allowed.',
      enum: ['today', 'yesterday'],
      type: 'string',
    },
    date: { format: 'date-time', type: 'string' },
    end: { format: 'date-time', type: 'string' },
    month: { maximum: 12, minimum: 1, type: 'integer' },
    offsetDays: { type: 'integer' },
    selector: {
      enum: [...timeIntentSelectorEnum],
      type: 'string',
    },
    start: { format: 'date-time', type: 'string' },
    year: { maximum: 9999, minimum: 1970, type: 'integer' },
  },
  required: ['selector'],
  type: 'object',
};

const searchMemoryTimeIntentSchema: JSONSchema7 = {
  additionalProperties: false,
  description:
    'Optional calendar-friendly time selector that the server always resolves into an exact createdAt timeRange. Prefer this for prompts like "December 2025", "last month", or "yesterday".',
  properties: {
    anchor: {
      anyOf: [
        {
          enum: ['today', 'yesterday'],
          type: 'string',
        },
        searchMemoryTimeIntentInnerSchema,
      ],
      description:
        'Anchor for relativeDay. Use the string "today"/"yesterday", or a non-recursive timeIntent object such as { "selector": "day", "date": "2025-12-15T00:00:00.000Z" }.',
    },
    date: { format: 'date-time', type: 'string' },
    end: { format: 'date-time', type: 'string' },
    month: { maximum: 12, minimum: 1, type: 'integer' },
    offsetDays: { type: 'integer' },
    selector: {
      enum: [...timeIntentSelectorEnum],
      type: 'string',
    },
    start: { format: 'date-time', type: 'string' },
    year: { maximum: 9999, minimum: 1970, type: 'integer' },
  },
  required: ['selector'],
  type: 'object',
};

const nullableString = (description?: string): JSONSchema7 => ({
  ...(description ? { description } : {}),
  type: ['string', 'null'],
});

const nullableStringArray = (description?: string): JSONSchema7 => ({
  ...(description ? { description } : {}),
  items: { type: 'string' },
  type: ['array', 'null'],
});

const nullableScore = (description: string): JSONSchema7 => ({
  description,
  maximum: 1,
  minimum: 0,
  type: ['number', 'null'],
});

const updateIdSchema = (layer: string): JSONSchema7 => ({
  description: `The ${layer} id returned by add${layer[0].toUpperCase()}${layer.slice(1)}Memory or shown as id="..." in searchUserMemory results.`,
  type: 'string',
});

/** Base memory fields every update*Memory call may change; omit or null to keep. */
const updateBaseProperties = (includeMemoryType: boolean): Record<string, JSONSchema7> => ({
  details: nullableString('Detailed information; omit or null to keep the stored value'),
  memoryCategory: nullableString('Memory category; omit or null to keep the stored value'),
  ...(includeMemoryType
    ? {
        memoryType: {
          description: `Memory type; omit or null to keep. Possible values: ${MEMORY_TYPES.join(' | ')}`,
          type: ['string', 'null'],
        } satisfies JSONSchema7,
      }
    : {}),
  summary: nullableString('Concise overview of this memory; omit or null to keep'),
  tags: nullableStringArray('Replaces the stored tags; omit or null to keep'),
  title: nullableString('Brief descriptive title; omit or null to keep'),
});

const removeLayerParameters: JSONSchema7 = {
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    reason: { type: 'string' },
  },
  required: ['id', 'reason'],
  type: 'object',
};

const contextAssociationItems = (kind: 'object' | 'subject', types: readonly string[]) =>
  ({
    additionalProperties: false,
    properties: {
      extra: {
        description: `Additional metadata about the ${kind}, a valid JSON string if present`,
        type: ['string', 'null'],
      },
      name: { description: `Name of the associated ${kind}`, type: 'string' },
      type: { enum: [...types], type: 'string' },
    },
    required: ['extra', 'name', 'type'],
    type: 'object',
  }) satisfies JSONSchema7;

const activityAssociationItems: JSONSchema7 = {
  additionalProperties: false,
  properties: {
    extra: { type: ['string', 'null'] },
    name: { type: 'string' },
    type: { type: 'string' },
  },
  required: ['name'],
  type: 'object',
};

export const MemoryManifest: BuiltinToolManifest = {
  api: [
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
                enum: [
                  'capturedAt',
                  'createdAt',
                  'endsAt',
                  'episodicDate',
                  'startsAt',
                  'updatedAt',
                ],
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
    {
      description:
        'Create a context memory that captures ongoing situations, projects, or environments. Include actors, resources, statuses, urgency/impact, and a clear description.',
      name: MemoryApiName.addContextMemory,
      parameters: {
        additionalProperties: false,
        properties: {
          details: {
            description: 'Optional detailed information',
            type: 'string',
          },
          memoryCategory: {
            description: 'Memory category',
            type: 'string',
          },
          memoryType: {
            description: 'Memory type',
            enum: MEMORY_TYPES,
            type: 'string',
          },
          summary: {
            description: 'Concise overview of this specific memory',
            type: 'string',
          },
          sourceIds: {
            description:
              'Stable source message ids that support this memory. Use [] when unavailable.',
            items: { type: 'string' },
            type: ['array', 'null'],
          },
          tags: {
            description: 'User defined tags that summarize the context facets',
            items: { type: 'string' },
            type: 'array',
          },
          title: {
            description: 'Brief descriptive title',
            type: 'string',
          },
          withContext: {
            additionalProperties: false,
            properties: {
              associatedObjects: {
                description:
                  'Array of objects describing involved roles, entities, or resources, [] empty if none',
                items: {
                  additionalProperties: false,
                  properties: {
                    extra: {
                      description:
                        'Additional metadata about the object, should always be a valid JSON string if present',
                      type: ['string', 'null'],
                    },
                    name: {
                      description: 'Name of the associated object',
                      type: 'string',
                    },
                    type: {
                      description: 'Type/category of the associated object',
                      enum: CONTEXT_OBJECT_TYPES,
                      type: 'string',
                    },
                  },
                  required: ['extra', 'name', 'type'],
                  type: 'object',
                },
                type: 'array',
              },
              associatedSubjects: {
                description:
                  'Array of JSON objects describing involved subjects or participants, [] empty if none',
                items: {
                  additionalProperties: false,
                  properties: {
                    extra: {
                      description:
                        'Additional metadata about the subject, should always be a valid JSON string if present',
                      type: ['string', 'null'],
                    },
                    name: {
                      description: 'Name of the associated subject',
                      type: 'string',
                    },
                    type: {
                      description: 'Type/category of the associated subject',
                      enum: CONTEXT_SUBJECT_TYPES,
                      type: 'string',
                    },
                  },
                  required: ['extra', 'name', 'type'],
                  type: 'object',
                },
                type: 'array',
              },
              currentStatus: {
                description:
                  "High level status markers (must be one of 'planned', 'ongoing', 'completed', 'aborted', 'on_hold', 'cancelled')",
                enum: CONTEXT_STATUS,
                type: 'string',
              },
              description: {
                description: 'Rich narrative describing the situation, timeline, or environment',
                type: 'string',
              },
              labels: {
                description: 'Model generated tags that summarize the context themes',
                items: { type: 'string' },
                type: 'array',
              },
              scoreImpact: {
                description: 'Numeric score (0-1 (0% to 100%)) describing importance',
                maximum: 1,
                minimum: 0,
                type: 'number',
              },
              scoreUrgency: {
                description: 'Numeric score (0-1 (0% to 100%)) describing urgency',
                maximum: 1,
                minimum: 0,
                type: 'number',
              },
              title: {
                description: 'Optional synthesized context headline',
                type: 'string',
              },
              type: {
                description:
                  "High level context archetype (e.g., 'project', 'relationship', 'goal')",
                type: 'string',
              },
            },
            required: [
              'associatedObjects',
              'associatedSubjects',
              'currentStatus',
              'description',
              'labels',
              'scoreImpact',
              'scoreUrgency',
              'title',
              'type',
            ],
            type: 'object',
          },
        },
        required: [
          'details',
          'memoryCategory',
          'memoryType',
          'summary',
          'tags',
          'title',
          'withContext',
        ],
        type: 'object',
      },
    },
    {
      description:
        'Record an activity memory capturing what happened, when, where, with whom, and how it felt. Include narrative, feedback, timing, associations, and tags.',
      name: MemoryApiName.addActivityMemory,
      parameters: {
        additionalProperties: false,
        properties: {
          details: {
            description: 'Optional detailed information or longer notes supporting the summary.',
            type: 'string',
          },
          memoryCategory: {
            description: 'Memory category best matching the activity (e.g., work, health).',
            type: 'string',
          },
          memoryType: {
            const: 'activity',
            description: 'Memory type; always activity.',
            type: 'string',
          },
          summary: {
            description: 'Concise overview of this activity.',
            type: 'string',
          },
          sourceIds: {
            description:
              'Stable source message ids that support this memory. Use [] when unavailable.',
            items: { type: 'string' },
            type: ['array', 'null'],
          },
          tags: {
            description: 'Model generated tags summarizing key facets of the activity.',
            items: { type: 'string' },
            type: 'array',
          },
          title: {
            description: 'Brief descriptive title for the activity.',
            type: 'string',
          },
          withActivity: {
            additionalProperties: false,
            properties: {
              associatedLocations: {
                description: 'Places linked to this activity.',
                items: {
                  additionalProperties: false,
                  properties: {
                    address: { type: ['string', 'null'] },
                    extra: { type: ['string', 'null'] },
                    name: { type: 'string' },
                    tags: { items: { type: 'string' }, type: ['array', 'null'] },
                    type: { type: 'string' },
                  },
                  required: ['name'],
                  type: 'object',
                },
                type: 'array',
              },
              associatedObjects: {
                description: 'Non-living entities or items tied to the activity.',
                items: {
                  additionalProperties: false,
                  properties: {
                    extra: { type: ['string', 'null'] },
                    name: { type: 'string' },
                    type: { type: 'string' },
                  },
                  required: ['name'],
                  type: 'object',
                },
                type: 'array',
              },
              associatedSubjects: {
                description: 'Living beings involved (people, pets, groups).',
                items: {
                  additionalProperties: false,
                  properties: {
                    extra: { type: ['string', 'null'] },
                    name: { type: 'string' },
                    type: { type: 'string' },
                  },
                  required: ['name'],
                  type: 'object',
                },
                type: 'array',
              },
              endsAt: {
                description: 'ISO 8601 end time if provided.',
                format: 'date-time',
                type: ['string', 'null'],
              },
              feedback: {
                description: 'Subjective feelings or evaluation of how the activity went.',
                type: ['string', 'null'],
              },
              metadata: {
                additionalProperties: true,
                description: 'Additional structured metadata to keep raw hints (JSON object).',
                type: ['object', 'null'],
              },
              narrative: {
                description: 'Factual story of what happened; required for recall.',
                type: 'string',
              },
              notes: {
                description: 'Short annotations distinct from narrative.',
                type: ['string', 'null'],
              },
              startsAt: {
                description: 'ISO 8601 start time if provided.',
                format: 'date-time',
                type: ['string', 'null'],
              },
              status: {
                description:
                  'Lifecycle status when mentioned. Use planned/completed/cancelled/ongoing/on_hold/pending. Omit if unclear.',
                enum: ['planned', 'completed', 'cancelled', 'ongoing', 'on_hold', 'pending'],
                type: ['string', 'null'],
              },
              tags: {
                description: 'Optional activity-specific tags or facets.',
                items: { type: 'string' },
                type: ['array', 'null'],
              },
              timezone: {
                description: 'IANA timezone string for the start/end times when provided.',
                type: ['string', 'null'],
              },
              type: {
                description: 'Activity type enum; choose the closest match.',
                enum: ACTIVITY_TYPES,
                type: 'string',
              },
            },
            required: [
              'narrative',
              'type',
              'associatedLocations',
              'associatedObjects',
              'associatedSubjects',
              'startsAt',
              'endsAt',
              'status',
              'tags',
              'timezone',
              'metadata',
              'feedback',
              'notes',
            ],
            type: 'object',
          },
        },
        required: [
          'title',
          'summary',
          'details',
          'memoryType',
          'memoryCategory',
          'tags',
          'withActivity',
        ],
        type: 'object',
      },
    },
    {
      description:
        'Add an identity memory describing enduring facts about a person, their role, relationship, and supporting evidence. Use to track self/others identities.',
      name: MemoryApiName.addIdentityMemory,
      parameters: {
        additionalProperties: false,
        properties: {
          details: {
            description: 'Optional detailed information',
            type: ['string', 'null'],
          },
          memoryCategory: {
            description: 'Memory category',
            type: 'string',
          },
          memoryType: {
            description: 'Memory type',
            enum: MEMORY_TYPES,
            type: 'string',
          },
          summary: {
            description: 'Concise overview of this specific memory',
            type: 'string',
          },
          tags: {
            description: 'Model generated tags that summarize the identity facets',
            items: { type: 'string' },
            type: 'array',
          },
          title: {
            description:
              'Honorific-style, concise descriptor (strength + domain/milestone), avoid bare job titles; e.g., "Trusted open-source maintainer", "Specializes in low-latency infra", "Former Aliyun engineer", "Cares for rescue cats"',
            type: 'string',
          },
          withIdentity: {
            additionalProperties: false,
            properties: {
              description: { type: 'string' },
              episodicDate: { type: ['string', 'null'] },
              extractedLabels: {
                items: { type: 'string' },
                type: 'array',
              },
              relationship: {
                enum: RELATIONSHIPS,
                type: 'string',
              },
              role: {
                description:
                  'Role explicitly mentioned for this identity entry (e.g., "platform engineer", "caregiver"); keep neutral and only use when evidence exists',
                type: 'string',
              },
              scoreConfidence: { type: 'number' },
              sourceIds: {
                description:
                  'Stable source message ids that support this memory. Use [] when unavailable.',
                items: { type: 'string' },
                type: ['array', 'null'],
              },
              sourceEvidence: { type: ['string', 'null'] },
              type: {
                enum: IDENTITY_TYPES,
                type: 'string',
              },
            },
            required: [
              'description',
              'episodicDate',
              'extractedLabels',
              'relationship',
              'role',
              'scoreConfidence',
              'sourceEvidence',
              'type',
            ],
            type: 'object',
          },
        },
        required: [
          'details',
          'memoryCategory',
          'memoryType',
          'summary',
          'tags',
          'title',
          'withIdentity',
        ],
        type: 'object',
      },
    },
    {
      description:
        'Create a preference memory that encodes durable directives or choices the assistant should follow. Include conclusionDirectives, scopes, and context.',
      name: MemoryApiName.addPreferenceMemory,
      parameters: {
        additionalProperties: false,
        properties: {
          details: {
            description: 'Optional detailed information',
            type: 'string',
          },
          memoryCategory: {
            description: 'Memory category',
            type: 'string',
          },
          memoryType: {
            description: 'Memory type',
            enum: MEMORY_TYPES,
            type: 'string',
          },
          summary: {
            description: 'Concise overview of this specific memory',
            type: 'string',
          },
          sourceIds: {
            description:
              'Stable source message ids that support this memory. Use [] when unavailable.',
            items: { type: 'string' },
            type: ['array', 'null'],
          },
          tags: {
            description: 'Model generated tags that summarize the preference facets',
            items: { type: 'string' },
            type: 'array',
          },
          title: {
            description: 'Brief descriptive title',
            type: 'string',
          },
          withPreference: {
            additionalProperties: false,
            properties: {
              appContext: {
                additionalProperties: false,
                description: 'Application/surface specific preference, if any',
                properties: {
                  app: {
                    description: 'App or product name this applies to',
                    type: ['string', 'null'],
                  },
                  feature: { type: ['string', 'null'] },
                  route: { type: ['string', 'null'] },
                  surface: {
                    description: 'e.g., chat, emails, code review, notes',
                    type: ['string', 'null'],
                  },
                },
                required: ['app', 'feature', 'route', 'surface'],
                type: ['object', 'null'],
              },
              conclusionDirectives: {
                description:
                  "Direct, self-contained instruction to the assistant from the user's perspective (what to do, not how to implement)",
                type: 'string',
              },
              extractedLabels: {
                description: 'Model generated tags that summarize the preference facets',
                items: { type: 'string' },
                type: 'array',
              },
              extractedScopes: {
                description:
                  'Array of JSON strings describing preference facets and applicable scopes',
                items: { type: 'string' },
                type: 'array',
              },
              originContext: {
                additionalProperties: false,
                description: 'Context of how/why this preference was expressed',
                properties: {
                  actor: {
                    description: "Who stated the preference; use 'User' for the user",
                    type: 'string',
                  },
                  applicableWhen: {
                    description: 'Conditions where this preference applies',
                    type: ['string', 'null'],
                  },
                  notApplicableWhen: {
                    description: 'Conditions where it does not apply',
                    type: ['string', 'null'],
                  },
                  scenario: {
                    description: 'Applicable scenario or use case',
                    type: ['string', 'null'],
                  },
                  trigger: {
                    description: 'What prompted this preference',
                    type: ['string', 'null'],
                  },
                },
                required: ['actor', 'applicableWhen', 'notApplicableWhen', 'scenario', 'trigger'],
                type: ['object', 'null'],
              },
              scorePriority: {
                description:
                  'Numeric prioritization weight (0-1 (0% to 100%)) where higher means more critical to respect',
                maximum: 1,
                minimum: 0,
                type: 'number',
              },
              suggestions: {
                description: 'Follow-up actions or assistant guidance derived from the preference',
                items: { type: 'string' },
                type: 'array',
              },
              type: {
                description:
                  "High level preference classification (e.g., 'lifestyle', 'communication')",
                type: 'string',
              },
            },
            required: [
              'appContext',
              'conclusionDirectives',
              'extractedLabels',
              'extractedScopes',
              'originContext',
              'scorePriority',
              'suggestions',
              'type',
            ],
            type: 'object',
          },
        },
        required: [
          'title',
          'summary',
          'tags',
          'details',
          'memoryCategory',
          'memoryType',
          'withPreference',
        ],
        type: 'object',
      },
    },
    {
      description:
        'Update an existing identity memory with refined details, relationships, roles, or tags. Use mergeStrategy to control replacement vs merge.',
      name: MemoryApiName.updateIdentityMemory,
      parameters: {
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          mergeStrategy: {
            enum: MERGE_STRATEGIES,
            type: 'string',
          },
          set: {
            additionalProperties: false,
            properties: {
              details: {
                description: 'Optional detailed information, use null for omitting the field',
                type: ['string', 'null'],
              },
              memoryCategory: {
                description: 'Memory category, use null for omitting the field',
                type: ['string', 'null'],
              },
              memoryType: {
                description: 'Memory type, use null for omitting the field',
                enum: MEMORY_TYPES,
                type: ['string', 'null'],
              },
              summary: {
                description:
                  'Concise overview of this specific memory, use null for omitting the field',
                type: ['string', 'null'],
              },
              tags: {
                description:
                  'Model generated tags that summarize the identity facets, use null for omitting the field',
                items: { type: 'string' },
                type: ['array', 'null'],
              },
              title: {
                description:
                  'Honorific-style, concise descriptor (strength + domain/milestone), avoid bare job titles; e.g., "Trusted open-source maintainer", "Specializes in low-latency infra", "Former Aliyun engineer", "Cares for rescue cats"; use null for omitting the field',
                type: ['string', 'null'],
              },
              withIdentity: {
                additionalProperties: false,
                properties: {
                  description: { type: ['string', 'null'] },
                  episodicDate: { type: ['string', 'null'] },
                  extractedLabels: {
                    items: { type: 'string' },
                    type: ['array', 'null'],
                  },
                  relationship: {
                    description: `Possible values: ${RELATIONSHIPS.join(' | ')}`,
                    type: ['string', 'null'],
                  },
                  role: {
                    description:
                      'Role explicitly mentioned for this identity entry (e.g., "platform engineer", "caregiver"); keep existing when not updated; use null for omitting the field',
                    type: ['string', 'null'],
                  },
                  scoreConfidence: { type: ['number', 'null'] },
                  sourceIds: {
                    description:
                      'Stable source message ids that support this memory. Use [] when unavailable.',
                    items: { type: 'string' },
                    type: ['array', 'null'],
                  },
                  sourceEvidence: { type: ['string', 'null'] },
                  type: {
                    description: `Possible values: ${IDENTITY_TYPES.join(' | ')}`,
                    type: ['string', 'null'],
                  },
                },
                required: ['description', 'extractedLabels', 'role'],
                type: 'object',
              },
            },
            required: ['withIdentity'],
            type: 'object',
          },
        },
        required: ['id', 'mergeStrategy', 'set'],
        type: 'object',
      },
    },
    {
      description:
        'Remove an identity memory when it is incorrect, obsolete, or duplicated. Always provide a concise reason.',
      name: MemoryApiName.removeIdentityMemory,
      parameters: {
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['id', 'reason'],
        type: 'object',
      },
    },
    {
      description:
        'Update an existing context memory (found via searchUserMemory) with new status, progress, actors, or details instead of adding a duplicate. Only the fields you send change; omit or null the rest.',
      name: MemoryApiName.updateContextMemory,
      parameters: {
        additionalProperties: false,
        properties: {
          id: updateIdSchema('context'),
          set: {
            additionalProperties: false,
            properties: {
              ...updateBaseProperties(true),
              withContext: {
                additionalProperties: false,
                properties: {
                  associatedObjects: {
                    description: 'Replaces the stored associated objects',
                    items: contextAssociationItems('object', CONTEXT_OBJECT_TYPES),
                    type: ['array', 'null'],
                  },
                  associatedSubjects: {
                    description: 'Replaces the stored associated subjects',
                    items: contextAssociationItems('subject', CONTEXT_SUBJECT_TYPES),
                    type: ['array', 'null'],
                  },
                  currentStatus: {
                    description: `Possible values: ${CONTEXT_STATUS.join(' | ')}`,
                    type: ['string', 'null'],
                  },
                  description: nullableString(
                    'Rich narrative describing the situation, timeline, or environment',
                  ),
                  scoreImpact: nullableScore('Importance score (0-1)'),
                  scoreUrgency: nullableScore('Urgency score (0-1)'),
                  title: nullableString('Synthesized context headline'),
                  type: nullableString("Context archetype (e.g., 'project', 'goal')"),
                },
                type: ['object', 'null'],
              },
            },
            type: 'object',
          },
        },
        required: ['id', 'set'],
        type: 'object',
      },
    },
    {
      description:
        'Remove a context memory when it is incorrect, obsolete, or duplicated. Always provide a concise reason.',
      name: MemoryApiName.removeContextMemory,
      parameters: removeLayerParameters,
    },
    {
      description:
        'Update an existing preference memory (found via searchUserMemory) when the user refines or changes it, instead of adding a duplicate. Only the fields you send change; omit or null the rest.',
      name: MemoryApiName.updatePreferenceMemory,
      parameters: {
        additionalProperties: false,
        properties: {
          id: updateIdSchema('preference'),
          set: {
            additionalProperties: false,
            properties: {
              ...updateBaseProperties(true),
              withPreference: {
                additionalProperties: false,
                properties: {
                  appContext: {
                    additionalProperties: false,
                    description: 'Application/surface specific preference, if any',
                    properties: {
                      app: { type: ['string', 'null'] },
                      feature: { type: ['string', 'null'] },
                      route: { type: ['string', 'null'] },
                      surface: { type: ['string', 'null'] },
                    },
                    required: ['app', 'feature', 'route', 'surface'],
                    type: ['object', 'null'],
                  },
                  conclusionDirectives: nullableString(
                    "Direct, self-contained instruction to the assistant from the user's perspective",
                  ),
                  extractedScopes: nullableStringArray(
                    'Replaces the stored preference scopes (JSON strings)',
                  ),
                  originContext: {
                    additionalProperties: false,
                    description: 'Context of how/why this preference was expressed',
                    properties: {
                      actor: { type: 'string' },
                      applicableWhen: { type: ['string', 'null'] },
                      notApplicableWhen: { type: ['string', 'null'] },
                      scenario: { type: ['string', 'null'] },
                      trigger: { type: ['string', 'null'] },
                    },
                    required: [
                      'actor',
                      'applicableWhen',
                      'notApplicableWhen',
                      'scenario',
                      'trigger',
                    ],
                    type: ['object', 'null'],
                  },
                  scorePriority: nullableScore('Priority weight (0-1)'),
                  suggestions: nullableStringArray('Replaces the stored follow-up suggestions'),
                },
                type: ['object', 'null'],
              },
            },
            type: 'object',
          },
        },
        required: ['id', 'set'],
        type: 'object',
      },
    },
    {
      description:
        'Remove a preference memory when it is incorrect, obsolete, or duplicated. Always provide a concise reason.',
      name: MemoryApiName.removePreferenceMemory,
      parameters: removeLayerParameters,
    },
    {
      description:
        'Update an existing activity memory (found via searchUserMemory) with corrected or new details such as outcome, status, timing, or feedback, instead of adding a duplicate. Only the fields you send change; omit or null the rest.',
      name: MemoryApiName.updateActivityMemory,
      parameters: {
        additionalProperties: false,
        properties: {
          id: updateIdSchema('activity'),
          set: {
            additionalProperties: false,
            properties: {
              ...updateBaseProperties(false),
              withActivity: {
                additionalProperties: false,
                properties: {
                  associatedLocations: {
                    description: 'Replaces the stored locations',
                    items: {
                      additionalProperties: false,
                      properties: {
                        address: { type: ['string', 'null'] },
                        extra: { type: ['string', 'null'] },
                        name: { type: 'string' },
                        tags: { items: { type: 'string' }, type: ['array', 'null'] },
                        type: { type: 'string' },
                      },
                      required: ['name'],
                      type: 'object',
                    },
                    type: ['array', 'null'],
                  },
                  associatedObjects: {
                    description: 'Replaces the stored objects',
                    items: activityAssociationItems,
                    type: ['array', 'null'],
                  },
                  associatedSubjects: {
                    description: 'Replaces the stored subjects',
                    items: activityAssociationItems,
                    type: ['array', 'null'],
                  },
                  endsAt: { format: 'date-time', type: ['string', 'null'] },
                  feedback: nullableString('Subjective feelings or evaluation'),
                  metadata: {
                    additionalProperties: true,
                    description: 'Keys merged into the stored metadata',
                    type: ['object', 'null'],
                  },
                  narrative: nullableString('Factual story of what happened'),
                  notes: nullableString('Short annotations distinct from narrative'),
                  startsAt: { format: 'date-time', type: ['string', 'null'] },
                  status: {
                    description:
                      'Possible values: planned | completed | cancelled | ongoing | on_hold | pending',
                    type: ['string', 'null'],
                  },
                  tags: nullableStringArray('Replaces the stored activity tags'),
                  timezone: nullableString('IANA timezone for startsAt/endsAt'),
                  type: {
                    description: `Possible values: ${ACTIVITY_TYPES.join(' | ')}`,
                    type: ['string', 'null'],
                  },
                },
                type: ['object', 'null'],
              },
            },
            type: 'object',
          },
        },
        required: ['id', 'set'],
        type: 'object',
      },
    },
    {
      description:
        'Remove an activity memory when it is incorrect, obsolete, or duplicated. Always provide a concise reason.',
      name: MemoryApiName.removeActivityMemory,
      parameters: removeLayerParameters,
    },
  ],
  identifier: 'lobe-user-memory',
  meta: {
    avatar: '🧠',
    description:
      'Store and recall user preferences, activities, identities, and contexts across conversations',
    title: 'Memory',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
