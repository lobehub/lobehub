import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';

import type { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MCPClient } from '../index';

const debugLog = vi.hoisted(() => vi.fn());

vi.mock('debug', () => ({ default: () => debugLog }));

const require = createRequire(import.meta.url);
const mcpHelloWorldRoot = path.dirname(require.resolve('mcp-hello-world/package.json'));
/** Local stdio entry (see mcp-hello-world `bin`); avoids `npx` so npm never reads this repo's overrides. */
const mcpHelloWorldStdio = path.join(mcpHelloWorldRoot, 'build', 'stdio.js');

describe('MCPClient', () => {
  // --- Updated Stdio Transport tests ---
  describe('Stdio Transport', () => {
    let mcpClient: MCPClient;
    const TIMEOUT = 120_000;
    const stdioConnection = {
      id: 'mcp-hello-world',
      name: 'Stdio SDK Test Connection',
      type: 'stdio' as const,
      command: process.execPath,
      args: [mcpHelloWorldStdio],
    };

    beforeEach(async () => {
      // args are now set directly in the connection object
      mcpClient = new MCPClient(stdioConnection);
      // Initialize the client - this starts the stdio process
      await mcpClient.initialize();
      // Add a small delay to allow the server process to fully start (optional, but can help)
      await new Promise((resolve) => setTimeout(resolve, 100));
    }, TIMEOUT);

    afterEach(async () => {
      await mcpClient?.disconnect();
    }, TIMEOUT);

    it(
      'initializes stdio and drains later stderr without retaining the startup listener',
      () => {
        expect(mcpClient).toBeInstanceOf(MCPClient);
        const { stderr } = mcpClient['transport'] as StdioClientTransport;
        expect(stderr?.listenerCount('data')).toBe(0);
        expect(stderr).toMatchObject({ readableFlowing: true });
      },
      TIMEOUT,
    );

    it(
      'should list tools via stdio',
      async () => {
        const result = await mcpClient.listTools();

        // Check exact length if no other tools are expected
        expect(result).toHaveLength(3);

        // Expect the tools defined in mock-sdk-server.ts
        expect(result).toMatchSnapshot();
      },
      TIMEOUT,
    );

    it(
      'refreshes all pages past a fresh SDK cache entry and rejects a nonterminating listing',
      async () => {
        const page = (name: string, nextCursor?: string) => ({
          nextCursor,
          tools: [{ name, inputSchema: { type: 'object' as const } }],
          ttlMs: 60_000,
        });
        const request = vi.spyOn(mcpClient['mcp'], 'request');
        try {
          request.mockResolvedValueOnce(page('A'));
          await expect(mcpClient.listTools()).resolves.toMatchObject([{ name: 'A' }]);
          request.mockResolvedValueOnce(page('B', 'page-2')).mockResolvedValueOnce(page('C'));
          await expect(mcpClient.listTools({ refreshCatalog: true })).resolves.toMatchObject([
            { name: 'B' },
            { name: 'C' },
          ]);
          request
            .mockResolvedValueOnce(page('D', 'again'))
            .mockResolvedValueOnce(page('D', 'again'));
          await expect(mcpClient.listTools({ refreshCatalog: true })).rejects.toThrow(
            'repeated pagination cursor',
          );
          await expect(mcpClient.listTools()).resolves.toMatchObject([
            { name: 'B' },
            { name: 'C' },
          ]);
        } finally {
          request.mockRestore();
        }
      },
      TIMEOUT,
    );

    it(
      'should call the "echo" tool via stdio',
      async () => {
        const toolName = 'echo';
        const toolArgs = { message: 'hello stdio' };
        // Expect the result format defined in mock-sdk-server.ts
        const expectedResult = {
          content: [{ type: 'text', text: 'You said: hello stdio' }],
        };

        const result = await mcpClient.callTool(toolName, toolArgs);
        expect(result).toEqual(expectedResult);
      },
      TIMEOUT,
    );

    it(
      'should call the "add" tool via stdio',
      async () => {
        const toolName = 'add';
        const toolArgs = { a: 5, b: 7 };

        const result = await mcpClient.callTool(toolName, toolArgs);
        expect(result).toEqual({
          content: [{ type: 'text', text: 'The sum is: 12' }],
        });
      },
      TIMEOUT,
    );
  });

  // Regression for https://github.com/lobehub/lobehub/issues/17307:
  // Only the SDK's default environment and explicit MCP settings may reach
  // the subprocess, including when startup fails.
  describe('Stdio env isolation (#17307)', () => {
    const TIMEOUT = 120_000;

    it('does not pass server process.env secrets to the main stdio transport', () => {
      const SECRET_KEY = 'LOBE_TEST_SECRET_LEAK';
      const SECRET_VALUE = 'super-secret-should-not-leak-1234';
      const ALLOWED_KEY = 'LOBE_TEST_USER_ENV';
      const ALLOWED_VALUE = 'user-configured-value';

      process.env[SECRET_KEY] = SECRET_VALUE;
      try {
        const mcpClient = new MCPClient({
          id: 'env-leak-transport-test',
          name: 'Env Leak Transport Test',
          type: 'stdio',
          command: process.execPath,
          args: ['-e', ''],
          env: { [ALLOWED_KEY]: ALLOWED_VALUE },
        } as any);

        // The SDK stores the env we hand it verbatim on the transport's server
        // params (default inherited vars are only merged later, at spawn time).
        const transportEnv: Record<string, string> = (mcpClient as any).transport?._serverParams
          ?.env;

        expect(transportEnv).toBeDefined();
        // server secret from process.env must NOT be handed to the transport
        expect(transportEnv[SECRET_KEY]).toBeUndefined();
        // user-configured env vars are still forwarded
        expect(transportEnv[ALLOWED_KEY]).toBe(ALLOWED_VALUE);
      } finally {
        delete process.env[SECRET_KEY];
      }
    });

    it(
      'retains startup diagnostics from the original child without leaking server secrets',
      async () => {
        const SECRET_KEY = 'LOBE_TEST_SECRET_LEAK';
        const SECRET_VALUE = 'super-secret-should-not-leak-1234';
        const ALLOWED_KEY = 'LOBE_TEST_USER_ENV';
        const ALLOWED_VALUE = 'user-configured-value';

        process.env[SECRET_KEY] = SECRET_VALUE;
        try {
          // Print only the two probed keys. Do not dump the test runner's environment.
          const childScript = `console.error('${SECRET_KEY}=' + (process.env.${SECRET_KEY} ?? '') + '\\n${ALLOWED_KEY}=' + (process.env.${ALLOWED_KEY} ?? '')); process.exit(1);`;
          const mcpClient = new MCPClient({
            id: 'env-leak-test',
            name: 'Env Leak Test',
            type: 'stdio',
            command: process.execPath,
            args: ['-e', childScript],
            env: { [ALLOWED_KEY]: ALLOWED_VALUE },
          } as any);

          let thrown: any;
          try {
            await mcpClient.initialize();
          } catch (error) {
            thrown = error;
          }

          expect(thrown).toBeDefined();
          const errorLog: string = thrown?.data?.metadata?.errorLog ?? '';
          // the child env dumped to stderr must not contain the server secret
          expect(errorLog).not.toContain(SECRET_VALUE);
          // sanity: user-configured env vars are still forwarded to the subprocess
          expect(errorLog).toContain(ALLOWED_VALUE);
        } finally {
          delete process.env[SECRET_KEY];
        }
      },
      TIMEOUT,
    );
    it(
      'runs a failing command once and bounds its diagnostic tail without logging it',
      async () => {
        const dir = await mkdtemp(path.join(tmpdir(), 'mcp-startup-'));
        const marker = path.join(dir, 'starts');
        const capture = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          const client = new MCPClient({
            args: [
              '-e',
              `require('node:fs').appendFileSync(process.argv[1], 'start\\n');
             process.stderr.write('x'.repeat(256 * 1024) + '\\n');
             process.stderr.write(process.env.TEST_API_KEY + '\\nlast diagnostic\\n');
             process.exitCode = 1;`,
              marker,
            ],
            command: process.execPath,
            env: { TEST_API_KEY: 'private-fixture-value' },
            name: 'failed startup',
            type: 'stdio',
          });
          const error = await client.initialize().catch((cause) => cause);
          const diagnostic = error?.data?.metadata?.errorLog;
          expect(await readFile(marker, 'utf8')).toBe('start\n');
          expect(diagnostic).toContain('last diagnostic');
          expect(diagnostic).not.toContain('private-fixture-value');
          expect(Buffer.byteLength(diagnostic)).toBeLessThanOrEqual(8192);
          expect(inspect([debugLog.mock.calls, capture.mock.calls])).not.toContain(
            'last diagnostic',
          );
        } finally {
          capture.mockRestore();
          await rm(dir, { force: true, recursive: true });
        }
      },
      TIMEOUT,
    );
  });

  // Error Handling tests remain the same...
  describe('Error Handling', () => {
    it('should throw error for unsupported connection type', () => {
      const connection = {
        id: 'invalid-test',
        name: 'Invalid Test Connection',
        type: 'invalid' as any,
      };
      expect(() => new MCPClient(connection as any)).toThrow(
        'Unsupported MCP connection type: invalid',
      );
    });
  });

  // Session expiration handling (remote MCP server restarted → stale session id)
  describe('Session expiration', () => {
    const sessionError = new Error(
      'Error POSTing to endpoint (HTTP 400): Bad Request: No valid session ID provided',
    );

    const buildClient = (mcp: Record<string, any>) => {
      const client = new MCPClient({
        name: 'HTTP Test Connection',
        type: 'http',
        url: 'https://example.com/mcp',
      });
      // The elicitation adapter holds this same SDK instance; stub its methods in place.
      Object.assign(client['mcp'], { getProtocolEra: vi.fn().mockReturnValue('legacy'), ...mcp });
      return client;
    };

    it('callTool should normalize an expired-session error into NoValidSessionId', async () => {
      const client = buildClient({ callTool: vi.fn().mockRejectedValue(sessionError) });

      await expect(client.callTool('echo', {})).rejects.toThrow('NoValidSessionId');
    });

    it('callTool should rethrow non-session errors untouched', async () => {
      const otherError = new Error('boom');
      const client = buildClient({ callTool: vi.fn().mockRejectedValue(otherError) });

      await expect(client.callTool('echo', {})).rejects.toBe(otherError);
    });

    it('listTools should normalize an expired-session error into NoValidSessionId', async () => {
      const client = buildClient({ listTools: vi.fn().mockRejectedValue(sessionError) });

      await expect(client.listTools()).rejects.toThrow('NoValidSessionId');
    });

    it('listTools should preserve non-session errors', async () => {
      const client = buildClient({ listTools: vi.fn().mockRejectedValue(new Error('boom')) });

      await expect(client.listTools()).rejects.toThrow('boom');
    });

    it('listResources should normalize an expired-session error into NoValidSessionId', async () => {
      const client = buildClient({ listResources: vi.fn().mockRejectedValue(sessionError) });

      await expect(client.listResources()).rejects.toThrow('NoValidSessionId');
    });

    it('listPrompts should normalize an expired-session error into NoValidSessionId', async () => {
      const client = buildClient({ listPrompts: vi.fn().mockRejectedValue(sessionError) });

      await expect(client.listPrompts()).rejects.toThrow('NoValidSessionId');
    });
  });

  describe('Log redaction', () => {
    const remoteErrorSecret = 'remote-generated-secret';
    const remoteErrorCodeSecret = 'remote-error-code-secret';
    const remoteErrorNameSecret = 'remote-error-name-secret';
    const sensitiveConnection = {
      auth: {
        accessToken: 'oauth-access-token-secret',
        refreshToken: 'oauth-refresh-token-secret',
        type: 'oauth2' as const,
      },
      headers: {
        Authorization: 'Bearer authorization-header-secret',
        Cookie: 'session=cookie-header-secret',
      },
      name: 'HTTP Test Connection',
      type: 'http' as const,
      url: 'https://url-user:url-password@example.com/path-token-secret?api_key=query-token-secret#fragment-token-secret',
    };
    const sensitiveValues = [
      remoteErrorSecret,
      remoteErrorCodeSecret,
      remoteErrorNameSecret,
      'oauth-access-token-secret',
      'oauth-refresh-token-secret',
      'authorization-header-secret',
      'cookie-header-secret',
      'url-user',
      'url-password',
      'path-token-secret',
      'query-token-secret',
      'fragment-token-secret',
    ];

    const buildClient = (mcp: Record<string, unknown>) => {
      const client = new MCPClient(sensitiveConnection);
      Object.assign(client['mcp'], { getProtocolEra: vi.fn().mockReturnValue('legacy'), ...mcp });
      return client;
    };

    const expectLogsToBeRedacted = (consoleError: ReturnType<typeof vi.spyOn>) => {
      const logOutput = inspect([debugLog.mock.calls, consoleError.mock.calls], { depth: null });
      for (const sensitiveValue of sensitiveValues) {
        expect(logOutput).not.toContain(sensitiveValue);
      }
      expect(logOutput).toContain('https://example.com');
      return logOutput;
    };

    beforeEach(() => {
      vi.clearAllMocks();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('redacts connection and remote error details during initialization', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const remoteError = Object.assign(new Error(remoteErrorSecret), {
        code: remoteErrorCodeSecret,
        name: remoteErrorNameSecret,
      });
      const client = buildClient({
        connect: vi.fn().mockRejectedValue(remoteError),
      });

      await expect(client.initialize()).rejects.toThrow(remoteErrorSecret);

      const logOutput = expectLogsToBeRedacted(consoleError);
      expect(logOutput).toContain("name: 'Error'");
    });

    it.each([
      {
        invoke: (client: MCPClient) => client.listTools(),
        method: 'listTools',
      },
      {
        invoke: (client: MCPClient) => client.listResources(),
        method: 'listResources',
      },
      {
        invoke: (client: MCPClient) => client.listPrompts(),
        method: 'listPrompts',
      },
    ])('redacts remote errors from $method logs', async ({ invoke, method }) => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const error = new Error(remoteErrorSecret);
      const client = buildClient({ [method]: vi.fn().mockRejectedValue(error) });

      await expect(invoke(client)).rejects.toBe(error);

      expectLogsToBeRedacted(consoleError);
    });

    it('does not log tool argument or result values', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const client = buildClient({
        callTool: vi.fn().mockResolvedValue({
          content: [{ text: 'tool-result-secret', type: 'text' }],
        }),
      });

      await client.callTool('read_records', { apiKey: 'tool-argument-secret' });

      const logOutput = expectLogsToBeRedacted(consoleError);
      expect(logOutput).not.toContain('tool-argument-secret');
      expect(logOutput).not.toContain('tool-result-secret');
    });

    it('does not log stdio args or environment values', () => {
      new MCPClient({
        args: ['--token', 'stdio-argument-secret'],
        command: 'local-mcp',
        env: { PRIVATE_KEY: 'stdio-env-secret' },
        name: 'Stdio Test Connection',
        type: 'stdio',
      });

      const logOutput = inspect(debugLog.mock.calls, { depth: null });
      expect(logOutput).not.toContain('stdio-argument-secret');
      expect(logOutput).not.toContain('stdio-env-secret');
      expect(logOutput).toContain('stdio transport');
    });
  });
});
