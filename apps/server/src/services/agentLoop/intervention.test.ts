import { create } from '@bufbuild/protobuf';
import { AgentRuntime, GeneralChatAgent } from '@lobechat/agent-runtime';
import { LobeActivatorManifest } from '@lobechat/builtin-tool-activator';
import { WebBrowsingManifest } from '@lobechat/builtin-tool-web-browsing';
import { dynamicInterventionAudits } from '@lobechat/builtin-tools/dynamicInterventionAudits';
import { generateToolsFromManifest } from '@lobechat/context-engine';
import type {
  BuiltinToolManifest,
  ExtendedHumanInterventionConfig,
  UserInterventionConfig,
} from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  PlanSchema,
  ToolCallSchema,
  ToolDefinitionSchema,
} from '@/server/modules/AgentLoop/proto/plan_pb';

import {
  continuedIntervention,
  evaluateIntervention,
  frozenIntervention,
  interventionFor,
} from './intervention';
import { projectTools } from './plan';

const modes = ['manual', 'allow-list', 'auto-run', 'headless'] as const;
const agent = new GeneralChatAgent({
  agentConfig: { maxSteps: 10 },
  dynamicInterventionAudits,
  modelRuntimeConfig: { model: 'gpt-4o-mini', provider: 'openai' },
  operationId: 'same-calls',
});

const cases: {
  allowList?: string[];
  args?: Record<string, unknown>;
  config?: ExtendedHumanInterventionConfig;
  known?: boolean;
  label: string;
  modes: string[];
  unattended?: boolean;
}[] = [
  { label: 'no declaration', modes: ['approved', 'pending', 'approved', 'approved'] },
  { label: 'never', config: 'never', modes: ['approved', 'pending', 'approved', 'approved'] },
  { label: 'required', config: 'required', modes: ['pending', 'pending', 'approved', 'approved'] },
  {
    label: 'always',
    config: 'always',
    allowList: ['tool/run'],
    modes: ['pending', 'pending', 'pending', 'rejected'],
  },
  {
    label: 'conditional match',
    config: [{ match: { key: 'public/*' }, policy: 'never' }],
    args: { key: 'public/1' },
    modes: ['approved', 'pending', 'approved', 'approved'],
  },
  {
    label: 'conditional miss',
    config: [{ match: { key: 'public/*' }, policy: 'never' }],
    args: { key: 'other/1' },
    modes: ['pending', 'pending', 'approved', 'approved'],
  },
  {
    label: 'allow list',
    config: 'required',
    allowList: ['tool/run'],
    modes: ['approved', 'approved', 'approved', 'approved'],
  },
  {
    label: 'global required',
    config: 'never',
    args: { path: '.env' },
    allowList: ['tool/run'],
    modes: ['pending', 'pending', 'approved', 'rejected'],
  },
  {
    label: 'global always',
    config: 'never',
    args: { command: 'cat /etc/passwd' },
    allowList: ['tool/run'],
    modes: ['pending', 'pending', 'pending', 'rejected'],
  },
  { label: 'unknown', known: false, modes: ['pending', 'pending', 'approved', 'approved'] },
  {
    label: 'unattended',
    config: 'required',
    unattended: true,
    modes: ['rejected', 'rejected', 'approved', 'approved'],
  },
  {
    label: 'already enabled',
    config: { dynamic: { type: 'activateToolsAudit', policy: 'required', default: 'never' } },
    args: { identifiers: ['tool'] },
    modes: ['approved', 'approved', 'approved', 'approved'],
  },
  {
    label: 'new tool',
    config: { dynamic: { type: 'activateToolsAudit', policy: 'required', default: 'never' } },
    args: { identifiers: ['other'] },
    modes: ['pending', 'pending', 'approved', 'approved'],
  },
];

const call = create(ToolCallSchema, { id: 'id', name: 'tool____run', argumentsJson: '{}' });

describe.each(modes)('legacy intervention parity in %s mode', (approvalMode) => {
  it.each(cases)(
    '$label',
    async ({ allowList, args, config, known = true, modes: expected, unattended }) => {
      const userConfig: UserInterventionConfig = { allowList, approvalMode, unattended };
      const tool = create(ToolDefinitionSchema, {
        apiName: 'run',
        namespace: 'tool',
        name: call.name,
        interventionJson: JSON.stringify(config ?? null),
      });
      const plan = create(PlanSchema, {
        interventionJson: JSON.stringify(userConfig),
        tools: known ? [tool] : [],
      });
      const argumentsJson = JSON.stringify(args ?? {});
      const decision = await evaluateIntervention(plan, tool, { ...call, argumentsJson });
      expect(decision.status).toBe(expected[modes.indexOf(approvalMode)]);
      expect(decision.approvalMode).toBe(approvalMode);
      const instructions = await agent.runner(
        {
          phase: 'llm_result',
          payload: {
            hasToolsCalling: true,
            parentMessageId: 'answer',
            toolsCalling: [
              {
                apiName: tool.apiName,
                arguments: argumentsJson,
                id: call.id,
                identifier: tool.namespace,
                type: 'builtin',
              },
            ],
          },
          session: { messageCount: 0, sessionId: 'test', status: 'running', stepCount: 0 },
        },
        AgentRuntime.createInitialState({
          operationId: 'comparison',
          userInterventionConfig: userConfig,
          operationToolSet: {
            enabledToolIds: known ? ['tool'] : [],
            manifestMap: known
              ? { tool: { identifier: 'tool', api: [{ name: 'run', humanIntervention: config }] } }
              : {},
            tools: [],
            sourceMap: {},
          } as NonNullable<Parameters<typeof agent.runner>[1]['operationToolSet']>,
          messages: [],
          status: 'running',
          stepCount: 0,
        }),
      );
      const instruction = Array.isArray(instructions) ? instructions[0] : instructions;
      expect(instruction.type).toBe(
        {
          approved: 'call_tool',
          pending: 'request_human_approve',
          rejected: 'resolve_blocked_tools',
        }[decision.status],
      );
      if (decision.status === 'rejected' && 'payload' in instruction)
        expect(instruction.payload).toMatchObject({
          blockedReason: decision.blockedReason,
          blockedContent: decision.blockedContent,
        });
    },
  );
});

function project(manifest: BuiltinToolManifest) {
  return projectTools(
    {
      tools: generateToolsFromManifest(manifest),
      toolExecutorMap: {},
      toolManifestMap: { [manifest.identifier]: manifest },
      toolSourceMap: {},
    } as unknown as Parameters<typeof projectTools>[0],
    {} as Parameters<typeof projectTools>[1],
  );
}

it('retains the effective manifest policy and runs real web search and activation in default headless turns', async () => {
  const tools = [...project(LobeActivatorManifest), ...project(WebBrowsingManifest)];
  const plan = create(PlanSchema, { interventionJson: JSON.stringify(interventionFor({})), tools });
  for (const api of ['activateTools', 'search']) {
    const definition = tools.find((item) => item.apiName === api)!;
    expect(definition.interventionJson).toBeTruthy();
    expect(
      await evaluateIntervention(plan, definition, {
        ...call,
        name: definition.name,
        argumentsJson: '{"identifiers":["other"]}',
      }),
    ).toMatchObject({ approvalMode: 'headless', status: 'approved' });
  }
});

it('uses the API rule before its tool, honors a continuation preference and never lifts headless', async () => {
  const manifest = {
    ...LobeActivatorManifest,
    humanIntervention: 'always' as const,
    api: LobeActivatorManifest.api.map((item) => ({
      ...item,
      humanIntervention: 'required' as const,
    })),
  };
  const [tool] = project(manifest);
  const plan = create(PlanSchema, { interventionJson: '{"approvalMode":"manual"}', tools: [tool] });
  expect(JSON.parse(tool.interventionJson)).toBe('required');
  expect((await evaluateIntervention(plan, tool, call)).status).toBe('pending');
  const remembered = tool.namespace + '/' + tool.apiName;
  const inherited = frozenIntervention(plan);
  const continued = continuedIntervention(inherited, {
    approvalMode: 'manual',
    allowList: [remembered, remembered],
  });
  expect(continued.allowList).toEqual([remembered]);
  for (const preference of [
    continued,
    continuedIntervention(inherited, { approvalMode: 'auto-run' }),
  ]) {
    plan.interventionJson = JSON.stringify(preference);
    expect((await evaluateIntervention(plan, tool, call)).status).toBe('approved');
  }
  expect(continuedIntervention({ approvalMode: 'headless' }, { approvalMode: 'auto-run' })).toEqual(
    { approvalMode: 'headless' },
  );
});
