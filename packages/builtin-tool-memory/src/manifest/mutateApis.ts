import type { LobeChatPluginApi } from '@lobechat/types';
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

import { MemoryApiName } from '../types';
import {
  activityAssociationItems,
  contextAssociationItems,
  nullableScore,
  nullableString,
  nullableStringArray,
  removeLayerParameters,
  updateBaseProperties,
  updateIdSchema,
} from './schemas';

export const mutateApis: LobeChatPluginApi[] = [
  {
    description:
      'Update an existing identity memory (found via searchUserMemory or listUserMemories) with refined details, relationships, roles, or tags. Use mergeStrategy to control replacement vs merge.',
    name: MemoryApiName.updateIdentityMemory,
    parameters: {
      additionalProperties: false,
      properties: {
        id: updateIdSchema('identity'),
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
    parameters: removeLayerParameters('identity'),
  },
  {
    description:
      'Update an existing context memory (found via searchUserMemory or listUserMemories) with new status, progress, actors, or details instead of adding a duplicate. Only the fields you send change; omit or null the rest.',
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
    parameters: removeLayerParameters('context'),
  },
  {
    description:
      'Update an existing preference memory (found via searchUserMemory or listUserMemories) when the user refines or changes it, instead of adding a duplicate. Only the fields you send change; omit or null the rest.',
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
                  required: ['actor', 'applicableWhen', 'notApplicableWhen', 'scenario', 'trigger'],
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
    parameters: removeLayerParameters('preference'),
  },
  {
    description:
      'Update an existing activity memory (found via searchUserMemory or listUserMemories) with corrected or new details such as outcome, status, timing, or feedback, instead of adding a duplicate. Only the fields you send change; omit or null the rest.',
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
    parameters: removeLayerParameters('activity'),
  },
];
