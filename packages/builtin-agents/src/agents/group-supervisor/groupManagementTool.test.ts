import { GroupManagementManifest, systemPrompt } from '@lobechat/builtin-tool-group-management';
import { describe, expect, it } from 'vitest';

const guidelines = systemPrompt.match(
  /<tool_usage_guidelines>([\s\S]*?)<\/tool_usage_guidelines>/,
)![1];

/** Each guideline line is "- toolName: parameters". */
const documentedTools = [...guidelines.matchAll(/^- (\w+): (.+)$/gm)].map(
  ([, name, params]) => [name, params] as const,
);

describe('group management prompt', () => {
  it('documents every tool the manifest exposes and no other', () => {
    expect(documentedTools.map(([name]) => name).sort()).toEqual(
      GroupManagementManifest.api.map((api) => api.name).sort(),
    );
  });

  it.each(documentedTools)('names the real parameters of %s', (name, params) => {
    const { properties = {}, required = [] } = GroupManagementManifest.api.find(
      (api) => api.name === name,
    )!.parameters as { properties?: Record<string, any>; required?: string[] };
    const documented = [...params.matchAll(/`(\w+)`/g)].map(([, param]) => param);

    expect(Object.keys(properties)).toEqual(expect.arrayContaining(documented));
    expect(documented).toEqual(expect.arrayContaining(required));

    const itemShape = params.match(/array of \{([^}]+)\}/)?.[1];
    if (!itemShape) return;

    const items = Object.values(properties).find((property) => property.type === 'array')!.items;
    const itemParams = itemShape.split(',').map((param) => param.trim().replace('?', ''));
    expect(Object.keys(items.properties)).toEqual(expect.arrayContaining(itemParams));
    expect(itemParams).toEqual(expect.arrayContaining(items.required));
  });
});
