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

export const agentName = {
  id: '0001-agent-name',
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
