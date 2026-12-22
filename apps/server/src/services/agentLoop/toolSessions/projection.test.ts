import { create } from '@bufbuild/protobuf';
import { AgentRuntime, GeneralChatAgent } from '@lobechat/agent-runtime';
import { describe, expect, it } from 'vitest';

import { buildConnectorManifests } from '@/libs/mcp/buildConnectorManifests';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { PlanSchema, ToolCallSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { connectorPolicies } from '@/server/services/aiAgent/pipeline/toolDiscovery/connectorPolicy';

import { evaluateIntervention } from '../intervention';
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
  function installed(overrides: Record<string, unknown> = {}, url = 'https://fixture.invalid/mcp') {
    const rows = [
      {
        userConnectorId: 'private-install',
        toolName: 'ask',
        permission: 'auto',
        crudType: 'read',
        inputSchema: { type: 'object' },
        metadata: { annotations: { readOnlyHint: true } },
        ...overrides,
      },
    ] as unknown as Parameters<typeof buildConnectorManifests>[1];
    const connections = [
      {
        id: 'private-install',
        identifier: 'fixture',
        isEnabled: true,
        name: 'fixture',
        mcpConnectionType: 'http',
        mcpServerUrl: url,
        credentials: null,
      },
    ] as unknown as Parameters<typeof buildConnectorManifests>[0];
    const [manifest] = buildConnectorManifests(connections, rows);
    expect(manifest).toBeDefined();
    const result = discovery({});
    result.toolManifestMap = { fixture: manifest };
    // Pinned tools do not need activation and have no source map entry.
    result.toolSourceMap = {};
    result.connectorToolPolicies = connectorPolicies(rows);
    return result;
  }
  it('routes a pinned, synced read to the eligible transport and withholds private credentials', () => {
    const remote = projectTools(installed(), deployment);
    expect(remote).toMatchObject([
      { executor: 'mcp', readOnly: true, approvalRequired: false, waitInTurn: false },
    ]);
    expect(
      JSON.stringify(remote, (_, value) => (typeof value === 'bigint' ? String(value) : value)),
    ).not.toMatch(/private-install|fixture\.invalid/);
    const local = installed({}, 'http://127.0.0.1:19440/mcp');
    expect(projectTools(local, deployment)).toEqual([]);
    expect(projectTools(local, deployment, 'authorized')).toMatchObject([
      {
        executor: 'device',
        target: 'authorized',
        readOnly: true,
        approvalRequired: false,
        waitInTurn: false,
      },
    ]);
  });
  // Transport read grants require explicit, non-contradictory evidence.
  // Approval is a separate decision made against the legacy manifest and
  // each call's arguments. An auto connector need not declare a read.
  const agent = new GeneralChatAgent({
    operationId: 'mcp-check',
    agentConfig: { maxSteps: 4 },
    modelRuntimeConfig: { model: 'test', provider: 'local' },
  });
  const modes = ['manual', 'allow-list', 'auto-run', 'headless'] as const;
  const cases = [
    { row: { crudType: 'write' }, readOnly: false, rule: null },
    { row: { metadata: null }, readOnly: false, rule: null },
    {
      row: { metadata: { annotations: { readOnlyHint: true, destructiveHint: true } } },
      readOnly: false,
      rule: null,
    },
    { row: { permission: 'needs_approval' }, readOnly: true, rule: 'required' },
    {
      row: { metadata: { annotations: { readOnlyHint: true }, mandatoryApproval: true } },
      readOnly: true,
      rule: 'always',
    },
    {
      row: { permission: 'needs_approval', metadata: { mandatoryApproval: true } },
      readOnly: false,
      rule: 'always',
    },
  ];
  describe.each(modes)('synced MCP intervention under %s', (approvalMode) => {
    it.each(cases)('matches the installed manifest for $row', async ({ row, readOnly, rule }) => {
      const source = installed(row);
      const [tool] = projectTools(source, deployment);
      expect(tool).toMatchObject({
        executor: 'mcp',
        readOnly,
        approvalRequired: !!rule,
        interventionJson: JSON.stringify(rule),
      });
      const config = { approvalMode, allowList: rule === 'always' ? ['fixture/ask'] : [] };
      const plan = create(PlanSchema, { interventionJson: JSON.stringify(config), tools: [tool] });
      const call = create(ToolCallSchema, { id: 'ask', name: tool.name, argumentsJson: '{}' });
      const actual = await evaluateIntervention(plan, tool, call);
      const legacy = await agent.runner(
        {
          phase: 'llm_result',
          payload: {
            hasToolsCalling: true,
            parentMessageId: 'prior',
            toolsCalling: [
              {
                id: call.id,
                identifier: 'fixture',
                apiName: 'ask',
                arguments: call.argumentsJson,
                type: 'mcp',
              },
            ],
          },
          session: { sessionId: 'test', messageCount: 0, status: 'running', stepCount: 0 },
        },
        AgentRuntime.createInitialState({
          operationId: 'mcp-check',
          userInterventionConfig: config,
          messages: [],
          status: 'running',
          stepCount: 0,
          operationToolSet: {
            enabledToolIds: ['fixture'],
            manifestMap: source.toolManifestMap,
            sourceMap: source.toolSourceMap,
            tools: source.tools ?? [],
          },
        }),
      );
      const kind = (Array.isArray(legacy) ? legacy[0] : legacy).type;
      expect(kind).toBe(
        {
          approved: 'call_tool',
          pending: 'request_human_approve',
          rejected: 'resolve_blocked_tools',
        }[actual.status],
      );
      if (rule === 'always')
        expect(actual.status).toBe(approvalMode === 'headless' ? 'rejected' : 'pending');
      else if (approvalMode === 'allow-list' || (approvalMode === 'manual' && rule === 'required'))
        expect(actual.status).toBe('pending');
      else expect(actual.status).toBe('approved');
    });
  });
  it('rejects unavailable, ambiguous and mismatched connector sources', () => {
    expect(projectTools(installed({ permission: 'disabled' }), deployment)).toEqual([]);
    const input = installed();
    input.toolSourceMap = { fixture: 'composio' };
    expect(projectTools(input, deployment)).toEqual([]);
    input.toolSourceMap = {};
    const row = {
      userConnectorId: 'private-install',
      toolName: 'ask',
      permission: 'auto',
      crudType: 'read',
    };
    for (const catalog of [[row, row], [{ ...row, metadata: { visibility: ['app'] } }], []]) {
      input.connectorToolPolicies = connectorPolicies(
        catalog as unknown as Parameters<typeof connectorPolicies>[0],
      );
      expect(projectTools(input, deployment)).toEqual([]);
    }
  });
  it('routes only an explicitly authorized device, never copying credentials or local transport parameters', () => {
    const local = discovery({
      type: 'stdio',
      command: 'private command',
      env: { TOKEN: 'private credential' },
      boundDevice: { deviceId: 'pinned' },
    });
    const tools = projectTools(local, deployment, 'selected');
    expect(tools).toMatchObject([
      { target: 'pinned', executor: 'device', approvalRequired: true, waitInTurn: false },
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
