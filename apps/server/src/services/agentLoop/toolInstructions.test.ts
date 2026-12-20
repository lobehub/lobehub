import { describe, expect, it } from 'vitest';

import { toolInstructions } from './toolInstructions';

const namespace = 'lobe-cloud-sandbox';
const offer = { namespace, apiName: 'readFile' };
const builtin = {
  api: [{ name: 'readFile' }],
  identifier: namespace,
  systemRole: 'read from the sandbox only',
  type: 'builtin',
};

describe('effective loop tool instructions', () => {
  it('keeps one trusted copy per eligible namespace and changes its revision with the role', () => {
    const instructions = (systemRole: string) =>
      toolInstructions(
        { toolManifestMap: { [namespace]: { ...builtin, systemRole } }, toolSourceMap: {} },
        [offer, offer],
      );
    const current = instructions(builtin.systemRole);
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({
      origin: 'builtin-tools',
      kind: 'instruction',
      required: true,
    });
    expect(current[0].text.split(builtin.systemRole)).toHaveLength(2);
    expect(instructions('new sandbox policy')[0].version).not.toBe(current[0].version);
  });
  it('never promotes third-party roles to system even with a builtin name or type', () => {
    const current = toolInstructions(
      {
        toolManifestMap: { [namespace]: builtin, other: { ...builtin, identifier: 'other' } },
        toolSourceMap: { [namespace]: 'mcp' },
      },
      [offer, { ...offer, namespace: 'other' }],
    );
    expect(current).toHaveLength(2);
    for (const item of current) {
      expect(item).toMatchObject({ kind: 'tool-reference', origin: 'builtin-tools' });
      expect(JSON.parse(item.text).description).toBe(builtin.systemRole);
    }
  });
  it('drops discovery-only and revoked roles, including denials of just one sibling API', () => {
    const discovery = {
      toolManifestMap: {
        [namespace]: { ...builtin, api: [...builtin.api, { name: 'writeFile' }] },
      },
      toolSourceMap: {},
    };
    expect(toolInstructions(discovery, [])).toEqual([]);
    expect(toolInstructions(discovery, [offer])).toEqual([]);
    expect(toolInstructions(discovery, [offer, { ...offer, apiName: 'writeFile' }])).toHaveLength(
      1,
    );
  });
});
