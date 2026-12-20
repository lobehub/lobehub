import { describe, expect, it } from 'vitest';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { projectTools } from '../plan';

const deployment = {
  LOOP_DEVICE_GATEWAY_URL: 'http://127.0.0.1:3000',
  LOOP_DEVICE_RECEIPT_TOKEN: 'local-device',
} as LoopDeployment;

function discovery(mcpParams: Record<string, unknown>) {
  return {
    tools: [
      {
        type: 'function',
        function: {
          name: 'fixture____ask____mcp',
          description: 'test',
          parameters: { type: 'object' },
        },
      },
    ],
    toolManifestMap: {
      fixture: {
        identifier: 'fixture',
        type: 'mcp',
        api: [{ name: 'ask', humanIntervention: 'always' }],
        mcpParams,
      },
    },
    toolExecutorMap: {},
    toolSourceMap: { fixture: 'mcp' },
  } as unknown as Parameters<typeof projectTools>[0];
}
describe('Device MCP routing', () => {
  it('routes only an explicitly authorized device, never copying credentials or local transport parameters', () => {
    const local = discovery({
      type: 'stdio',
      command: 'private command',
      env: { TOKEN: 'private credential' },
      boundDevice: { deviceId: 'pinned' },
    });
    const tools = projectTools(local, deployment, 'selected');
    expect(tools).toMatchObject([
      { target: 'pinned', executor: 'device', approvalRequired: true, waitInTurn: true },
    ]);
    expect(tools[0].scopes[2]).toBe('mcp.device.v1');
    expect(JSON.stringify(tools, (_, v) => (typeof v === 'bigint' ? String(v) : v))).not.toContain(
      'private',
    );
    expect(projectTools(local, deployment, 'selected', false)).toEqual([]);
    expect(projectTools(local, deployment, 'selected', true, 'other-workspace')).toEqual([]);
    expect(projectTools(local, {} as LoopDeployment, 'selected')).toEqual([]);
  });
  it('keeps public direct MCP separate from local HTTP and denies ambiguous targets', () => {
    const publicEndpoint = discovery({ type: 'http', url: 'https://mcp.example.org' });
    expect(projectTools(publicEndpoint, deployment)).toMatchObject([
      { executor: 'mcp', target: 'fixture' },
    ]);
    const local = discovery({ type: 'http', url: 'http://127.0.0.1:3010' });
    expect(projectTools(local, deployment)).toEqual([]);
    expect(projectTools(local, deployment, 'target')).toMatchObject([
      { executor: 'device', target: 'target' },
    ]);
  });
});
