import type { BuiltinToolManifest } from '@lobechat/types';
import {
  A2UI_DOCS_TOOL_DESCRIPTION,
  A2UI_DOCS_TOOL_PARAMETERS,
  A2UI_TOOL_DESCRIPTION,
  A2UI_TOOL_META,
  A2UI_TOOL_PARAMETERS,
} from '@lobehub/a2ui/tool';

import { systemPrompt } from './systemRole';
import { A2uiApiName, A2uiIdentifier } from './types';

const SANDBOX_SCHEMA = {
  properties: {
    allowedNetworkDomains: {
      description: 'Explicit network domain allowlist the script needs (e.g. ["api.github.com"]).',
      items: { type: 'string' },
      type: 'array',
    },
    command: {
      description: 'Argv array run inside /workspace/script (e.g. ["python3", "fetch.py"]).',
      items: { type: 'string' },
      minItems: 1,
      type: 'array',
    },
    credentialKeys: {
      description: 'Authorized credential environment variable names required by the script.',
      items: { type: 'string' },
      type: 'array',
    },
    entryFile: {
      description: 'Relative path of the primary script file inside files.',
      type: 'string',
    },
    files: {
      additionalProperties: { type: 'string' },
      description: 'Map of relative script file paths to source contents.',
      type: 'object',
    },
    timeoutMs: {
      description: 'Optional execution timeout in milliseconds (1000..120000, default 30000).',
      type: 'number',
    },
  },
  required: ['entryFile', 'files', 'command'],
  type: 'object',
} as const;

/**
 * The card tool as `@lobehub/a2ui` defines it: `renderUI` draws a static card, `readCardDocs`
 * reads full schemas on demand, and `createLiveSurface` / `repairLiveSurfaceScript` manage
 * sandbox-backed refreshable cards whose UI skeleton and outputSchema stay immutable.
 */
export const A2uiManifest: BuiltinToolManifest = {
  api: [
    {
      description: A2UI_TOOL_DESCRIPTION,
      name: A2uiApiName.renderUI,
      parameters: A2UI_TOOL_PARAMETERS,
    },
    {
      description: A2UI_DOCS_TOOL_DESCRIPTION,
      name: A2uiApiName.readCardDocs,
      parameters: A2UI_DOCS_TOOL_PARAMETERS,
      renderDisplayControl: 'collapsed',
    },
    {
      description:
        'Create a live, refreshable A2UI report backed by a sandbox script. The UI skeleton (operations) and outputSchema are immutable after creation: bind every dynamic value with {"@path": "/..."}, omit inline updateDataModel, and write the JSON dataModel to $A2UI_OUTPUT_PATH (/workspace/output/data.json). Runs a dry-run first and returns errors to fix if it fails.',
      name: A2uiApiName.createLiveSurface,
      parameters: {
        properties: {
          operations: {
            description:
              'Immutable A2UI 1.0 createSurface + updateComponents messages (must NOT contain updateDataModel).',
            items: { type: 'object' },
            type: 'array',
          },
          outputSchema: {
            description: 'Immutable JSON Schema describing the top-level JSON object written to data.json.',
            type: 'object',
          },
          presentation: {
            enum: ['inline', 'full'],
            type: 'string',
          },
          sandbox: SANDBOX_SCHEMA,
          title: {
            description: 'Short human-readable report title.',
            type: 'string',
          },
        },
        required: ['title', 'operations', 'outputSchema', 'sandbox'],
        type: 'object',
      },
    },
    {
      description:
        'Repair ONLY the sandbox fetch script of an existing LiveSurface when upstream data sources fail. The UI skeleton and outputSchema stay immutable; the repaired script is dry-run verified against the original outputSchema before saving.',
      name: A2uiApiName.repairLiveSurfaceScript,
      parameters: {
        properties: {
          sandbox: SANDBOX_SCHEMA,
          surfaceId: {
            description: 'Existing LiveSurface id to repair.',
            type: 'string',
          },
        },
        required: ['surfaceId', 'sandbox'],
        type: 'object',
      },
    },
  ],
  identifier: A2uiIdentifier,
  // The package's 🧩 reads as "plugin" among the other tools; a chart says what the cards hold.
  // Title and description are localized as `tools.builtins.lobe-a2ui.*`.
  meta: { ...A2UI_TOOL_META, avatar: '📊' },
  systemRole: systemPrompt,
  type: 'builtin',
};
