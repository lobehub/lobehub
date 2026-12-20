import { LobeAgentManifest } from '@lobechat/builtin-tool-lobe-agent';
import { MessageManifest } from '@lobechat/builtin-tool-message';
import { SkillsApiName, SkillsManifest } from '@lobechat/builtin-tool-skills';
import { WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { generateToolsFromManifest } from '@lobechat/context-engine';
import type { BuiltinToolManifest } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { projectTools } from './plan';

function project(manifest: BuiltinToolManifest) {
  const discovery = {
    tools: generateToolsFromManifest(manifest),
    toolExecutorMap: {},
    toolManifestMap: { [manifest.identifier]: manifest },
    toolSourceMap: {},
  } as unknown as Parameters<typeof projectTools>[0];
  return projectTools(discovery, {} as Parameters<typeof projectTools>[1]);
}

describe('agent skill authoring policy', () => {
  it('only auto-runs the two explicit authoring reads', () => {
    const tools = project(SkillsManifest);
    expect(
      tools.filter((tool) => tool.readOnly && !tool.approvalRequired).map((tool) => tool.apiName),
    ).toEqual([SkillsApiName.listSkills, SkillsApiName.getSkill]);
    for (const apiName of [
      SkillsApiName.createSkill,
      SkillsApiName.updateSkill,
      SkillsApiName.runCommand,
      SkillsApiName.execScript,
    ]) {
      expect(tools.find((tool) => tool.apiName === apiName)).toMatchObject({
        approvalRequired: true,
        readOnly: false,
      });
    }
  });

  it('respects an explicit intervention on a read and invalidates the old definition', () => {
    const apiName = SkillsApiName.listSkills;
    const original = project(SkillsManifest).find((tool) => tool.apiName === apiName)!;
    const guarded = project({
      ...SkillsManifest,
      api: SkillsManifest.api.map((api) =>
        api.name === apiName ? { ...api, humanIntervention: 'required' } : api,
      ),
    }).find((tool) => tool.apiName === apiName)!;
    expect(guarded).toMatchObject({ approvalRequired: true, readOnly: true });
    expect(guarded.version).not.toEqual(original.version);
  });
});

describe('manifest call constraints', () => {
  it('retains the built-in invocation cap, ordered APIs and todo mutations', () => {
    expect(
      project(WebBrowsingManifest).find((t) => t.apiName === 'search')?.maxCallsPerOperation,
    ).toBe(10);
    const ordered = MessageManifest.api.filter((api) => api.ordered).map((api) => api.name);
    expect(ordered.length).toBeGreaterThan(1);
    expect(
      project(MessageManifest)
        .filter((t) => t.ordered)
        .map((t) => t.apiName),
    ).toEqual(ordered);
    expect(
      project(LobeAgentManifest)
        .filter((t) => t.ordered)
        .map((t) => t.apiName)
        .sort(),
    ).toEqual(['clearTodos', 'createTodos', 'updateTodos']);
  });
  it('invalidates the old definition when the argument used to order writes changes', () => {
    const withKey = (key: string) =>
      project({
        ...SkillsManifest,
        api: SkillsManifest.api.map((api) => ({ ...api, serializeBy: key })),
      })[0];
    expect(withKey('path').serializeBy).toBe('path');
    expect(withKey('path').version).not.toBe(withKey('file').version);
  });
});
