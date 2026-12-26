import { ACTIVATE_TOOLS_AUDIT, APPROVAL_FREE_TOOL_IDS } from '@lobechat/builtin-tool-activator';
import {
  CLOUD_SANDBOX_DELETE_AUDIT,
  CloudSandboxManifest,
} from '@lobechat/builtin-tool-cloud-sandbox';
import { DASHBOARD_DRY_RUN_AUDIT, DashboardManifest } from '@lobechat/builtin-tool-dashboard';
import { describe, expect, it } from 'vitest';

import { builtinTools } from '.';
import { dynamicInterventionAudits } from './dynamicInterventionAudits';

describe('dynamicInterventionAudits', () => {
  it('registers every dynamic audit a builtin manifest references', () => {
    const referenced = [...DashboardManifest.api, ...CloudSandboxManifest.api]
      .map((api) => api.humanIntervention)
      .filter((config): config is { dynamic: { type: string } } =>
        Boolean(config && typeof config === 'object' && 'dynamic' in config),
      )
      .map((config) => config.dynamic.type);

    expect(referenced).toContain(DASHBOARD_DRY_RUN_AUDIT);
    expect(referenced).toContain(CLOUD_SANDBOX_DELETE_AUDIT);
    for (const type of referenced) expect(dynamicInterventionAudits).toHaveProperty(type);
  });

  it('asks the user for a dashboard dry run when the host cannot read the version', async () => {
    // A missing resolver would fall back to the manifest's `default: never`.
    await expect(
      dynamicInterventionAudits[DASHBOARD_DRY_RUN_AUDIT]({ versionId: 'v1', widgetId: 'w1' }),
    ).resolves.toBe(true);
  });

  it('asks before a sandbox delete unless every path is claimed regenerable', async () => {
    const audit = dynamicInterventionAudits[CLOUD_SANDBOX_DELETE_AUDIT];
    // `always`: auto-run mode cannot skip a permanent delete of irreplaceable files.
    expect(
      CloudSandboxManifest.api.find((api) => api.name === 'deleteFiles')?.humanIntervention,
    ).toEqual({
      dynamic: { default: 'never', policy: 'always', type: CLOUD_SANDBOX_DELETE_AUDIT },
    });

    await expect(audit({ paths: ['/workspace/notes.md'] })).resolves.toBe(true);
    await expect(audit({ paths: ['/workspace/a'], regenerableOnly: false })).resolves.toBe(true);
    // A truthy non-boolean is not the flag the storage service enforces.
    await expect(audit({ paths: ['/workspace/a'], regenerableOnly: 'true' })).resolves.toBe(true);
    await expect(audit({})).resolves.toBe(true);
    await expect(
      audit({ paths: ['/workspace/app/node_modules'], regenerableOnly: true }),
    ).resolves.toBe(false);
  });

  describe('tools activated without approval', () => {
    // Every API that runs without approval. A new one that writes or acts outside
    // the conversation should ask when it is called instead of joining this list.
    const unaskedApis: Record<string, string[]> = {
      'builtin-calculator': [
        'base',
        'calculate',
        'defintegrate',
        'differentiate',
        'evaluate',
        'execute',
        'integrate',
        'limit',
        'solve',
        'sort',
      ],
      // The one tool whose writes run unasked, by product decision. Deleting a
      // library cannot be undone, so it still asks.
      'builtin-knowledge-base': [
        'addFiles',
        'createDocument',
        'createKnowledgeBase',
        'getFileDetail',
        'listFiles',
        'listKnowledgeBases',
        'readKnowledge',
        'removeFiles',
        'searchKnowledgeBase',
        'updateDocument',
        'viewKnowledgeBase',
      ],
      'builtin-skill-store': ['searchSkill'],
    };

    it('covers exactly the reviewed builtins', () => {
      expect([...APPROVAL_FREE_TOOL_IDS].sort()).toEqual(Object.keys(unaskedApis).sort());
    });

    it.each(Object.entries(unaskedApis))('%s asks before every other API', (id, expected) => {
      const manifest = builtinTools.find((tool) => tool.identifier === id)?.manifest;
      expect(manifest).toBeDefined();

      const unasked = manifest!.api
        .filter((api) => !['always', 'required'].includes(api.humanIntervention as string))
        .map((api) => api.name);
      expect(unasked.sort()).toEqual(expected);
    });

    // `isMergedKnowledgeBase` lets the documents tool in when it is this one.
    it('the merged knowledge base tool asks only before deleting a library', () => {
      const merged = builtinTools
        .find((tool) => tool.identifier === 'lobe-agent-documents')
        ?.resolveManifest?.({ libraryToolsMerged: true });
      const namesOf = (asks: boolean) =>
        merged?.api
          .filter(
            (api) => ['always', 'required'].includes(api.humanIntervention as string) === asks,
          )
          .map((api) => api.name)
          .sort();

      expect(namesOf(true)).toEqual(['deleteKnowledgeBase']);
      expect(namesOf(false)).toEqual([
        'addFiles',
        'copyDocument',
        'createDocument',
        'createFolder',
        'createKnowledgeBase',
        'getFileDetail',
        'listDocuments',
        'listFiles',
        'listKnowledgeBases',
        'modifyNodes',
        'moveDocuments',
        'readDocument',
        'removeDocument',
        'removeFiles',
        'renameDocument',
        'replaceDocumentContent',
        'searchKnowledgeBase',
        'updateLoadRule',
      ]);
    });

    it('decides through the registered audit', async () => {
      const audit = dynamicInterventionAudits[ACTIVATE_TOOLS_AUDIT];
      await expect(audit({ identifiers: ['builtin-knowledge-base'] }, {})).resolves.toBe(false);
      await expect(
        audit({ identifiers: ['builtin-knowledge-base', 'some-mcp-server'] }, {}),
      ).resolves.toBe(true);
    });
  });
});
