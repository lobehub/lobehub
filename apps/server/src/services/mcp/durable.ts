import { isDeepStrictEqual } from 'node:util';

import { getMcpToolVisibility, isMcpToolVisibleTo } from '@lobechat/const/mcpApp';
import { isDeclaredMcpReadOnly, modelMcpResult } from '@lobechat/utils/mcpModelResult';
import { isRecord } from '@lobechat/utils/object';
import { stableJsonDigest } from '@lobechat/utils/stableJsonDigest';
import Ajv from 'ajv';
import Ajv2019 from 'ajv/dist/2019';
import Ajv2020 from 'ajv/dist/2020';

import type { McpTool } from '@/libs/mcp';
import type { McpInteraction } from '@/libs/mcp/continuation';
import type { ToolCallResult } from '@/libs/mcp/types';

function compile(schema: Record<string, unknown>) {
  // Never resolve schema references over the network or run async validators.
  const dialect = schema.$schema;
  const Engine =
    dialect === 'https://json-schema.org/draft/2020-12/schema'
      ? Ajv2020
      : dialect === 'https://json-schema.org/draft/2019-09/schema'
        ? Ajv2019
        : Ajv;
  const validate = new Engine({ strict: false, ownProperties: true }).compile(schema);
  if ('$async' in validate && validate.$async)
    throw new Error('Unsupported asynchronous MCP schema');
  return validate;
}

/** Compile before dispatch. Tasks use a raw transport and bypass the
 * SDK's output validation, including after the original session closed. */
export async function prepareModelCall(
  tools: McpTool[],
  name: string,
  args: unknown,
  expectedSchema?: Record<string, unknown>,
  interaction?: McpInteraction,
  requireReadOnly = false,
) {
  const matches = tools.filter((tool) => tool.name === name);
  if (matches.length !== 1 || !isRecord(args)) return;
  const [current] = matches;
  if (requireReadOnly && !isDeclaredMcpReadOnly(current.annotations)) return;
  if (expectedSchema && !isDeepStrictEqual(current.inputSchema, expectedSchema)) return;
  if (!isMcpToolVisibleTo(getMcpToolVisibility(current._meta, true), 'model')) return;
  try {
    if (compile(current.inputSchema)(args) !== true) return;
    const schema = current.outputSchema;
    const output = schema === undefined ? undefined : compile(schema);
    const outputDigest =
      schema !== undefined && interaction ? await stableJsonDigest(schema) : undefined;
    if (interaction?.resume && interaction.resume.outputDigest !== outputDigest) return;
    return {
      interaction:
        interaction && outputDigest
          ? {
              ...interaction,
              suspend: (pause: Parameters<McpInteraction['suspend']>[0]) =>
                interaction.suspend({ ...pause, outputDigest }),
            }
          : interaction,
      project: (result: ToolCallResult) => publicToolResult(result, output),
    };
  } catch {
    return;
  }
}

/** A malformed success does not turn a completed write into a retry. */
export function publicToolResult(
  result: ToolCallResult,
  validate?: (data: unknown) => unknown,
): ToolCallResult {
  const projected = modelMcpResult(result);
  if (!projected) return failedResult('MCP response exceeded the authorized result budget.');
  if (
    validate &&
    !result.isError &&
    (result.structuredContent === undefined || validate(result.structuredContent) !== true)
  )
    return failedResult('MCP response did not match its output schema.');
  return projected;
}

function failedResult(reason: string): ToolCallResult {
  return {
    isError: true,
    content: [
      { type: 'text', text: reason + ' The tool ran and must not be repeated automatically.' },
    ],
  };
}
