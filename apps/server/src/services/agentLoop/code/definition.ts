import { create } from '@bufbuild/protobuf';

import {
  type ToolDefinition,
  ToolDefinitionSchema,
} from '@/server/modules/AgentLoop/proto/plan_pb';

import { version } from '../sources';

export const codeName = 'lobe_code__runProgram';
const reserved = new Set(['constructor', '__proto__', 'prototype', 'then']);

export function includeCodeMode(tools: ToolDefinition[], enabled: boolean) {
  if (!enabled || tools.some((tool) => tool.name === codeName)) return tools;
  const allowed = tools
    .filter((tool) => ['plugin', 'mcp'].includes(tool.executor) && !reserved.has(tool.name))
    .slice(0, 128);
  if (!allowed.length) return tools;
  const scopes = allowed.map((tool) => tool.name);
  const definition = {
    apiName: 'runProgram',
    namespace: 'lobe-code-mode',
    name: codeName,
    target: 'lobe-code-mode',
    executor: 'code',
    readOnly: false,
    approvalRequired: false,
    waitInTurn: true,
    timeoutMs: 1_800_000n,
    scopes: ['code', 'builtin', ...scopes],
    schemaJson: JSON.stringify({
      type: 'object',
      required: ['source'],
      additionalProperties: false,
      properties: { source: { type: 'string', minLength: 1, maxLength: 16384 } },
    }),
    description:
      'Run an isolated JavaScript async function body. Use await tools["name"](args) with the corresponding tool schema and return a small JSON value. Each call returns {success, content}. Up to eight sequential calls, no network or files. Approval ends the script and resumes only that call. Allowed proxies: ' +
      scopes.join(', '),
  };
  return [
    ...tools,
    create(ToolDefinitionSchema, {
      ...definition,
      version: version([definition, allowed.map((tool) => [tool.name, String(tool.version)])]),
    }),
  ];
}
