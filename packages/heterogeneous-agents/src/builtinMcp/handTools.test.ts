import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ASK_USER_TOOL_NAME } from '../askUser/constants';
import {
  buildHandMcpTools,
  HAND_MCP_CLOUD_SANDBOX_TOOLS,
  HAND_MCP_LOCAL_SYSTEM_TOOLS,
} from './handTools';
import { LobeBuiltinMcpServer } from './LobeBuiltinMcpServer';
import { buildLobeHubMcpTools, type LobeHubToolPort } from './lobehubTools';

// Valid 1x1 transparent PNG
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let server: LobeBuiltinMcpServer;

afterEach(async () => {
  await server?.stop();
});

const connectClient = async (url: string): Promise<Client> => {
  const transport = new StreamableHTTPClientTransport(new URL(url));
  const client = new Client({ name: 'hand-test', version: '0' }, { capabilities: {} });
  await client.connect(transport);
  return client;
};

describe('buildHandMcpTools + LobeBuiltinMcpServer', () => {
  it('mounts local-system Hand tools only on the registered Brain-Hand operation', async () => {
    const exec = vi.fn<LobeHubToolPort['exec']>(async (_opId, input) => ({
      content: `ran ${input.identifier}.${input.api}`,
      success: true,
    }));
    const search = vi.fn<LobeHubToolPort['search']>(async () => ({
      categories: [],
      kind: 'categories',
    }));

    server = new LobeBuiltinMcpServer({
      extraTools: buildLobeHubMcpTools({ exec, search }),
    });
    await server.start();

    server.registerOperation('op-hand', undefined, {
      extraTools: buildHandMcpTools({ exec }, 'local-system'),
    });
    server.registerOperation('op-plain');

    const handClient = await connectClient(server.urlForOperation('op-hand'));
    const plainClient = await connectClient(server.urlForOperation('op-plain'));
    try {
      const handNames = (await handClient.listTools()).tools.map((t) => t.name);
      const plainNames = (await plainClient.listTools()).tools.map((t) => t.name);

      expect(handNames).toContain(ASK_USER_TOOL_NAME);
      expect(handNames).toContain('lobehub_search');
      expect(handNames).toContain('lobehub_exec');
      for (const spec of HAND_MCP_LOCAL_SYSTEM_TOOLS) {
        expect(handNames).toContain(spec.name);
        expect(plainNames).not.toContain(spec.name);
      }

      const res = await handClient.callTool({
        arguments: { path: '/Users/dev/app/README.md' },
        name: 'read_file',
      });
      expect(res).toMatchObject({
        content: [{ text: 'ran lobe-local-system.readFile', type: 'text' }],
      });
      expect(exec).toHaveBeenCalledWith('op-hand', {
        api: 'readFile',
        arguments: { path: '/Users/dev/app/README.md' },
        identifier: 'lobe-local-system',
      });
    } finally {
      await handClient.close();
      await plainClient.close();
    }
  });

  it('returns multimodal image blocks from read_file directly to the MCP client', async () => {
    const exec = vi.fn<LobeHubToolPort['exec']>(async () => ({
      content: '[Image: shot.png]',
      images: [{ data: TINY_PNG_BASE64, mimeType: 'image/png' }],
      success: true,
    }));

    server = new LobeBuiltinMcpServer();
    await server.start();
    server.registerOperation('op-img', undefined, {
      extraTools: buildHandMcpTools({ exec }, 'local-system'),
    });

    const client = await connectClient(server.urlForOperation('op-img'));
    try {
      const res = (await client.callTool({
        arguments: { path: '/Users/dev/Desktop/shot.png' },
        name: 'read_file',
      })) as { content: Array<{ data?: string; mimeType?: string; text?: string; type: string }> };

      expect(res.content).toEqual([
        { text: '[Image: shot.png]', type: 'text' },
        { data: TINY_PNG_BASE64, mimeType: 'image/png', type: 'image' },
      ]);
    } finally {
      await client.close();
    }
  });

  it('mounts cloud-sandbox tools for cloud-sandbox mode and none for none mode', () => {
    const exec = vi.fn<LobeHubToolPort['exec']>();
    const sandboxTools = buildHandMcpTools({ exec }, 'cloud-sandbox');
    expect(sandboxTools.map((t) => t.name)).toEqual(
      HAND_MCP_CLOUD_SANDBOX_TOOLS.map((t) => t.name),
    );
    expect(buildHandMcpTools({ exec }, 'none')).toEqual([]);
  });

  it('sends SSE progress keepalives while a slow Hand command is running', async () => {
    const exec = vi.fn<LobeHubToolPort['exec']>(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { content: 'ok', success: true };
    });

    server = new LobeBuiltinMcpServer({ progressIntervalMs: 10 });
    await server.start();
    server.registerOperation('op-slow', undefined, {
      extraTools: buildHandMcpTools({ exec }, 'local-system'),
    });

    const client = await connectClient(server.urlForOperation('op-slow'));
    try {
      const onprogress = vi.fn();
      const res = await client.callTool(
        {
          _meta: { progressToken: 'tok-1' },
          arguments: { command: 'pnpm test', description: 'Run test suite' },
          name: 'run_command',
        },
        { onprogress },
      );
      expect(res).toMatchObject({ content: [{ text: 'ok', type: 'text' }] });
      expect(onprogress).toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });
});
