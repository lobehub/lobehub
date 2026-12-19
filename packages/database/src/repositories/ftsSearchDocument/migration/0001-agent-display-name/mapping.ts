import { analysis } from '../0000-initial-search-indexes/analysis';
import {
  boolean,
  icuText,
  keyword,
  mixedText,
  ownershipProperties,
  projectionMetadataProperties,
  timestampProperties,
} from '../0000-initial-search-indexes/fields';
import type { FtsSearchMappingMigration } from '../types';

/** Agents gain their user-facing display `name`, which lists show ahead of the role `title`. */
export const agentDisplayName = {
  id: '0001-agent-display-name',
  analysis,
  definitions: {
    agents: {
      mappings: {
        dynamic: 'strict',
        properties: {
          ...ownershipProperties,
          ...projectionMetadataProperties,
          ...timestampProperties,
          description: mixedText,
          id: keyword,
          name: mixedText,
          slug: icuText,
          system_role: mixedText,
          tags: icuText,
          title: mixedText,
          virtual: boolean,
        },
      },
      schemaVersion: 2,
    },
  },
} as const satisfies FtsSearchMappingMigration;
