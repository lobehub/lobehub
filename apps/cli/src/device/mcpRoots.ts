import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { GatewayMcpParams } from '@lobechat/device-gateway-client';
import { z } from 'zod';

const value = z
  .string()
  .min(1)
  .max(1024)
  .refine((v) => !/[\p{Cc}]/u.test(v));
const grants = z
  .array(
    z
      .object({
        name: value,
        command: value,
        args: z.array(z.string().max(2048)).max(64),
        deviceId: value,
        directories: z.array(value).min(1).max(8),
        serverUrl: value,
        userId: value,
        workspaceId: value.optional(),
      })
      .strict(),
  )
  .max(16);
type Scope = { deviceId: string; serverUrl: string; userId: string; workspaceId?: string };

function findGrant(params: GatewayMcpParams, scope: Scope) {
  const raw = process.env.LOBEHUB_CLI_MCP_ROOTS;
  if (
    !raw ||
    Buffer.byteLength(raw) > 16 * 1024 ||
    params.type !== 'stdio' ||
    !path.isAbsolute(params.command) ||
    Object.keys(params.env ?? {}).length
  )
    return;
  try {
    const matches = grants
      .parse(JSON.parse(raw))
      .filter(
        (rule) =>
          rule.command === params.command &&
          rule.name === params.name &&
          rule.args.length === params.args.length &&
          rule.args.every((v, i) => v === params.args[i]) &&
          rule.deviceId === scope.deviceId &&
          rule.userId === scope.userId &&
          rule.workspaceId === scope.workspaceId &&
          rule.serverUrl === scope.serverUrl,
      );
    return matches.length === 1 ? matches[0] : undefined;
  } catch {
    // Never echo paths or server input in diagnostics.
    return;
  }
}

async function snapshot(params: GatewayMcpParams, scope: Scope) {
  const grant = findGrant(params, scope);
  if (!grant) return;
  try {
    const home = await realpath(homedir());
    const roots = await Promise.all(
      grant.directories.map(async (directory) => {
        if (!path.isAbsolute(directory)) return;
        const canonical = await realpath(directory);
        const info = await stat(canonical);
        if (
          !info.isDirectory() ||
          canonical === path.parse(canonical).root ||
          canonical === home ||
          home.startsWith(canonical + path.sep)
        )
          return;
        return { dev: info.dev, ino: info.ino, uri: pathToFileURL(canonical).href };
      }),
    );
    const executable = await stat(grant.command);
    if (
      !executable.isFile() ||
      roots.some((item) => !item) ||
      new Set(roots.map((item) => item?.uri)).size !== roots.length
    )
      return;
    return { dev: executable.dev, ino: executable.ino, roots: roots.filter((item) => !!item) };
  } catch {
    return;
  }
}

/**
 * An explicit local permission to list selected directories. MCP roots are
 * hints, not a filesystem sandbox. No network-supplied setting creates a
 * grant. Only an isolated, already authorized CLI process gets this closure.
 */
export async function trustedMcpRoots(params: GatewayMcpParams, scope: Scope) {
  const initial = await snapshot(params, scope);
  if (!initial) return;
  return async () => {
    const current = await snapshot(params, scope);
    if (!current || JSON.stringify(current) !== JSON.stringify(initial))
      throw new Error('MCP root grant is no longer valid');
    return current.roots.map(({ uri }) => ({ uri }));
  };
}
