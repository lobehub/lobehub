// @vitest-environment node
import type { AgentState } from '@lobechat/agent-runtime';
import { LocalSystemManifest } from '@lobechat/builtin-tool-local-system';
import { describe, expect, it } from 'vitest';

import { toolOf } from './request';

const executor = (type: 'builtin' | 'mcp') => {
  const id = LocalSystemManifest.identifier;
  const manifestMap = { [id]: { ...LocalSystemManifest, type } };
  return toolOf({ operationToolSet: { manifestMap, sourceMap: {} } } as unknown as AgentState, id)
    .executor;
};

describe('toolOf', () => {
  it('sends the calls of a built-in device tool to the device', () => {
    expect(executor('builtin')).toBe('device');
  });

  // Its approval follows the rules of the connector, so it must not reach the device.
  it('leaves a connector with the name of a device tool to its own server', () => {
    expect(executor('mcp')).toBe('');
  });
});
