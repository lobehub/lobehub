import type { Client, Implementation, ServerCapabilities } from '@modelcontextprotocol/client';
import { parse as parseShellArgs } from 'shell-quote';

const STDERR_TAIL_LINES = 15;
const DEFAULT_INSPECT_TIMEOUT_MS = 30_000;
const MCP_METHOD_NOT_FOUND = -32_601;

export interface McpInspectionOptions {
  directory: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  stdio?: string;
  timeoutMs?: number;
  url?: string;
}

export interface McpInspectionResult {
  /** Set when a remote HTTP server rejected unauthenticated introspection (401/403). */
  authBlocked?: boolean;
  prompts: Array<Record<string, unknown>>;
  resources: Array<Record<string, unknown>>;
  serverInfo?: Implementation;
  tools: Array<Record<string, unknown>>;
}

interface Page<T> {
  items: T[];
  nextCursor?: string;
}

export const parseKeyValueArgs = (
  entries: string[] | undefined,
  separator: '=' | ':',
  flagName: string,
): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const entry of entries ?? []) {
    const idx = entry.indexOf(separator);
    if (idx <= 0) {
      throw new Error(
        `Invalid ${flagName}. Expected ${separator === '=' ? 'KEY=VALUE' : '"Header-Name: value"'}.`,
      );
    }
    const key = entry.slice(0, idx).trim();
    const value = entry.slice(idx + 1).trim();
    if (!key) {
      throw new Error(
        `Invalid ${flagName}. Expected ${separator === '=' ? 'KEY=VALUE' : '"Header-Name: value"'}.`,
      );
    }
    result[key] = value;
  }
  return result;
};

export const parseStdioCommand = (input: string): { args: string[]; command: string } => {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('The --stdio command cannot be empty.');
  }

  // Pass a literal identity lookup so `$VAR` tokens are preserved instead of erased.
  const tokens = parseShellArgs(trimmed, (key) => `$${key}`);
  const argv: string[] = [];
  for (const token of tokens) {
    if (typeof token !== 'string') {
      const op = 'op' in token ? token.op : 'comment' in token ? '#' : String(token);
      throw new Error(
        `Unsupported shell syntax "${op}" in --stdio command. Pass a direct executable and arguments, and use --env KEY=VALUE for environment variables.`,
      );
    }
    argv.push(token);
  }

  if (argv.length === 0) {
    throw new Error('The --stdio command cannot be empty.');
  }

  return { args: argv.slice(1), command: argv[0] };
};

const isAuthRejectedError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: number | string; message?: string; status?: number };
  if (err.status === 401 || err.status === 403) return true;
  if (err.code === 401 || err.code === 403 || err.code === -32_001) return true;
  const msg = String(err.message ?? '');
  return /\b(401|403|unauthorized|forbidden|authentication required|missing api key|invalid api key)\b/i.test(
    msg,
  );
};

const collectPages = async <T>(loadPage: (cursor?: string) => Promise<Page<T>>): Promise<T[]> => {
  const items: T[] = [];
  let cursor: string | undefined;

  do {
    const page = await loadPage(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);

  return items;
};

const collectCapabilityPages = async <T>(
  loadPage: (cursor?: string) => Promise<Page<T>>,
): Promise<T[]> => {
  try {
    return await collectPages(loadPage);
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === MCP_METHOD_NOT_FOUND
    ) {
      return [];
    }
    throw error;
  }
};

const listCapabilities = async (client: Client, capabilities?: ServerCapabilities) => {
  const prompts = capabilities?.prompts
    ? await collectCapabilityPages(async (cursor) => {
        const page = await client.listPrompts(cursor ? { cursor } : undefined);
        return {
          items: page.prompts as unknown as Array<Record<string, unknown>>,
          nextCursor: page.nextCursor,
        };
      })
    : [];

  const resources = capabilities?.resources
    ? await collectCapabilityPages(async (cursor) => {
        const page = await client.listResources(cursor ? { cursor } : undefined);
        return {
          items: page.resources as unknown as Array<Record<string, unknown>>,
          nextCursor: page.nextCursor,
        };
      })
    : [];

  const resourceTemplates = capabilities?.resources
    ? await collectCapabilityPages(async (cursor) => {
        const page = await client.listResourceTemplates(cursor ? { cursor } : undefined);
        return {
          items: page.resourceTemplates as unknown as Array<Record<string, unknown>>,
          nextCursor: page.nextCursor,
        };
      })
    : [];

  const tools = capabilities?.tools
    ? await collectCapabilityPages(async (cursor) => {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        return {
          items: page.tools as unknown as Array<Record<string, unknown>>,
          nextCursor: page.nextCursor,
        };
      })
    : [];

  return {
    prompts,
    resources: [...resources, ...resourceTemplates],
    tools,
  };
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Connect to a local stdio or remote Streamable HTTP MCP server and discover
 * its `serverInfo`, `tools`, `resources`, and `prompts`.
 *
 * When a remote HTTP server rejects unauthenticated introspection (HTTP 401/403),
 * returns `authBlocked: true` instead of throwing so `init` can still scaffold a
 * valid manifest with `cloudEndpoint`.
 */
export const inspectMcpServer = async (
  options: McpInspectionOptions,
): Promise<McpInspectionResult> => {
  if (Boolean(options.stdio) === Boolean(options.url)) {
    throw new Error('Provide exactly one MCP connection: --stdio <command> or --url <url>.');
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_INSPECT_TIMEOUT_MS;
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');

  const client = new Client(
    { name: 'lobehub-cli-mcp-introspect', version: '1.0.0' },
    {
      inputRequired: { autoFulfill: false },
      versionNegotiation: { mode: options.url ? 'auto' : 'legacy' },
    },
  );

  const stderrLines: string[] = [];
  let transport;
  if (options.stdio) {
    const { args, command } = parseStdioCommand(options.stdio);
    const { getDefaultEnvironment, StdioClientTransport } =
      await import('@modelcontextprotocol/client/stdio');
    const stdio = new StdioClientTransport({
      args,
      command,
      cwd: options.directory,
      env: { ...getDefaultEnvironment(), ...options.env },
      stderr: 'pipe',
    });
    stdio.stderr?.on('data', (chunk: Buffer) => {
      stderrLines.push(...chunk.toString('utf8').split('\n').filter(Boolean));
      if (stderrLines.length > STDERR_TAIL_LINES) {
        stderrLines.splice(0, stderrLines.length - STDERR_TAIL_LINES);
      }
    });
    transport = stdio;
  } else {
    transport = new StreamableHTTPClientTransport(new URL(options.url!), {
      requestInit: options.headers ? { headers: options.headers } : undefined,
    });
  }

  try {
    return await withTimeout(
      (async () => {
        await client.connect(transport);
        const capabilities = await listCapabilities(client, client.getServerCapabilities());
        return {
          ...capabilities,
          serverInfo: client.getServerVersion(),
        };
      })(),
      timeoutMs,
      'MCP server introspection',
    );
  } catch (error) {
    const message = (error as Error)?.message ?? String(error);
    if (options.url && isAuthRejectedError(error)) {
      return {
        authBlocked: true,
        prompts: [],
        resources: [],
        tools: [],
      };
    }

    const detail =
      stderrLines.length > 0 ? `${message}\n\nServer stderr:\n${stderrLines.join('\n')}` : message;
    throw new Error(detail, { cause: error });
  } finally {
    await client.close().catch(() => undefined);
  }
};

/** Redact secrets even when a server echoes only the credential part of a header. */
export const inspectWithSafeDiagnostics = async (
  inspect: typeof inspectMcpServer,
  options: McpInspectionOptions,
) => {
  try {
    return await inspect(options);
  } catch (error) {
    const values = [...Object.values(options.env ?? {}), ...Object.values(options.headers ?? {})];
    if (options.url) {
      const url = new URL(options.url);
      values.push(url.username, url.password, ...url.searchParams.values());
    }
    const secrets = values
      .flatMap((value) => [value, value.replace(/^(?:Bearer|Basic)\s+/i, '')])
      .filter(Boolean)
      .flatMap((value) => [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)])
      .sort((a, b) => b.length - a.length);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      secrets.reduce((text, secret) => text.replaceAll(secret, '[redacted]'), message),
      { cause: error },
    );
  }
};
