#!/usr/bin/env bun
/**
 * Standalone local MCP stdio server for LobeHub Phone Use (Phase 1A: macOS iPhone Mirroring).
 *
 * Lets you test the exact `@lobechat/device-control/iphone-mirror` engine immediately in
 * an already-running LobeHub Desktop (Settings -> MCP) or any MCP client without waiting
 * for a full Electron build.
 */
import { readFile } from 'node:fs/promises';
import readline from 'node:readline';

import { PhoneUseManifest } from '../../packages/builtin-tool-phone-use/src/manifest';
import { type PhoneUseApiName } from '../../packages/device-control/src/iphoneMirror';
import { createLocalIphoneMirrorRuntime } from './auvExec';

const PROTOCOL_VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
const TOOL_PREFIX = 'phone_';

const toMcpToolName = (apiName: string) =>
  `${TOOL_PREFIX}${apiName.replaceAll(/([A-Z])/g, '_$1').toLowerCase()}`;

const apiByToolName = new Map<string, PhoneUseApiName>();
const MCP_TOOLS = PhoneUseManifest.api.map((api) => {
  const toolName = toMcpToolName(api.name);
  apiByToolName.set(toolName, api.name as PhoneUseApiName);
  return {
    description: api.description,
    inputSchema: api.parameters,
    name: toolName,
  };
});

const runtime = createLocalIphoneMirrorRuntime();

const send = (payload: Record<string, unknown>) => {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
};

const extractScreenshotPath = (data: unknown): string | undefined => {
  if (typeof data !== 'object' || data === null) return undefined;
  const capture = (data as Record<string, unknown>).capture;
  if (typeof capture !== 'object' || capture === null) return undefined;
  const filePath = (capture as Record<string, unknown>).screenshotPath;
  return typeof filePath === 'string' && filePath.length > 0 ? filePath : undefined;
};

const mimeFromPath = (filePath: string): string => {
  if (filePath.endsWith('.png')) return 'image/png';
  if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) return 'image/jpeg';
  return 'image/webp';
};

const handleRequest = async (request: Record<string, unknown>) => {
  const id = request.id;
  if (id === undefined) return; // Notification

  const method = request.method;
  const params =
    typeof request.params === 'object' && request.params !== null
      ? (request.params as Record<string, unknown>)
      : {};

  try {
    if (method === 'initialize') {
      const offered = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      send({
        id,
        jsonrpc: '2.0',
        result: {
          capabilities: { tools: { listChanged: false } },
          instructions: PhoneUseManifest.systemRole,
          protocolVersion: PROTOCOL_VERSIONS.has(offered) ? offered : '2025-06-18',
          serverInfo: { name: 'lobe-phone-use-mirror', version: '0.1.0' },
        },
      });
      return;
    }

    if (method === 'ping') {
      send({ id, jsonrpc: '2.0', result: {} });
      return;
    }

    if (method === 'tools/list') {
      send({ id, jsonrpc: '2.0', result: { tools: MCP_TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name : '';
      const apiName = apiByToolName.get(toolName);
      if (!apiName) {
        send({
          error: { code: -32_602, message: `Unknown tool: ${toolName}` },
          id,
          jsonrpc: '2.0',
        });
        return;
      }

      const rawArgs =
        typeof params.arguments === 'object' && params.arguments !== null
          ? (params.arguments as Record<string, unknown>)
          : {};
      const { reasoning: _reasoning, ...args } = rawArgs;
      const result = await runtime.dispatch(apiName, args);

      const content: Array<Record<string, unknown>> = [
        { text: JSON.stringify(result, null, 2), type: 'text' },
      ];

      // Attach inline screenshot for multimodal MCP clients so the model sees the iPhone immediately.
      const screenshotPath = result.ok ? extractScreenshotPath(result.data) : undefined;
      if (screenshotPath) {
        try {
          const bytes = await readFile(screenshotPath);
          content.push({
            data: bytes.toString('base64'),
            mimeType: mimeFromPath(screenshotPath),
            type: 'image',
          });
        } catch {
          // Keep text path even if reading the image fails
        }
      }

      send({
        id,
        jsonrpc: '2.0',
        result: { content, isError: !result.ok },
      });
      return;
    }

    send({
      error: { code: -32_601, message: `Method not found: ${String(method)}` },
      id,
      jsonrpc: '2.0',
    });
  } catch (error) {
    send({
      error: {
        code: -32_603,
        message: error instanceof Error ? error.message : String(error),
      },
      id,
      jsonrpc: '2.0',
    });
  }
};

const rl = readline.createInterface({ crlfDelay: Infinity, input: process.stdin });
let queue = Promise.resolve();

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue = queue.then(async () => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      send({ error: { code: -32_700, message: 'Parse error' }, id: null, jsonrpc: '2.0' });
      return;
    }
    await handleRequest(parsed);
  });
});
