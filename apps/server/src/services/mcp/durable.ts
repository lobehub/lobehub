import { isDeepStrictEqual } from 'node:util';

import { getMcpToolVisibility, isMcpToolVisibleTo } from '@lobechat/const/mcpApp';
import { isRecord } from '@lobechat/utils/object';
import Ajv from 'ajv';

import type { McpTool } from '@/libs/mcp';
import type { ToolCallResult } from '@/libs/mcp/types';

const maxResultBytes = 1024 * 1024;

export function acceptsModelCall(
  tools: McpTool[],
  name: string,
  args: unknown,
  expectedSchema?: Record<string, unknown>,
) {
  const matches = tools.filter((tool) => tool.name === name);
  if (matches.length !== 1 || !isRecord(args)) return false;
  const [current] = matches;
  if (expectedSchema && !isDeepStrictEqual(current.inputSchema, expectedSchema)) return false;
  if (!isMcpToolVisibleTo(getMcpToolVisibility(current._meta, true), 'model')) return false;
  try {
    // Compile only for the current call. Never cache authorization or default
    // arguments from an earlier subject, issuer or schema version.
    const validate = new Ajv({ strict: false, ownProperties: true }).compile(current.inputSchema);
    return validate(args) === true;
  } catch {
    return false;
  }
}

/** Resource blocks stay structured for the content processor. App-only
 * metadata is not model input, including metadata nested in resources. */
export function publicToolResult(result: ToolCallResult): ToolCallResult {
  const encoded = JSON.stringify(
    {
      content: result.content,
      isError: result.isError,
      structuredContent: result.structuredContent,
    },
    (key, value) => (key === '_meta' ? undefined : value),
  );
  if (Buffer.byteLength(encoded) > maxResultBytes) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: 'MCP response exceeded the authorized result budget. The tool ran and must not be repeated automatically.',
        },
      ],
    };
  }
  return JSON.parse(encoded);
}
