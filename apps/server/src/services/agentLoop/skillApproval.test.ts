import { LobeAgentManifest } from '@lobechat/builtin-tool-lobe-agent';
import { MessageManifest } from '@lobechat/builtin-tool-message';
import { SkillsApiName, SkillsManifest } from '@lobechat/builtin-tool-skills';
import { WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { generateToolsFromManifest } from '@lobechat/context-engine';
import type { BuiltinToolManifest } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { projectTools } from './plan';

function project(manifest: BuiltinToolManifest, deviceId?: string) {
  const discovery = {
    tools: generateToolsFromManifest(manifest),
    toolExecutorMap: {},
    toolManifestMap: { [manifest.identifier]: manifest },
    toolSourceMap: {},
  } as unknown as Parameters<typeof projectTools>[0];
  return projectTools(
    discovery,
    {
      LOOP_DEVICE_GATEWAY_URL: 'http://localhost',
      LOOP_DEVICE_RECEIPT_TOKEN: 'k'.repeat(32),
    } as Parameters<typeof projectTools>[1],
    deviceId,
  );
}

describe('agent skill authoring policy', () => {
  it('routes script execution to the selected device under its declared policy', () => {
    const script = (deviceId?: string) =>
      project(SkillsManifest, deviceId).find((tool) => tool.apiName === 'execScript');
    expect(script()).toMatchObject({ executor: 'adapter' });
    expect(script('dev')).toMatchObject({
      executor: 'device',
      target: 'dev',
      approvalRequired: true,
      waitInTurn: true,
      scopes: ['builtin', 'builtin', 'skill.device.v1'],
    });
  });
  it('keeps explicit read grants independent of the declared intervention rule', () => {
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
      const rule = SkillsManifest.api.find((api) => api.name === apiName)?.humanIntervention;
      expect(tools.find((tool) => tool.apiName === apiName)).toMatchObject({
        interventionJson: JSON.stringify(rule ?? null),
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
