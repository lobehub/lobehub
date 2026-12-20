import type { GatewayMcpParams } from '@lobechat/device-gateway-client';
import type { Progress } from '@modelcontextprotocol/client';

import type { McpInteraction } from './continuation';

/** A caller that persists its own dispatch must see the result of exactly one
 * invocation, including an indeterminate connection loss. */
export type DeviceMcpInvocation = {
  params: GatewayMcpParams;
  apiName: string;
  arguments: string;
  expectedSchema: Record<string, unknown>;
  requireReadOnly?: boolean;
};
/** Retained only by the authorizing UI host, never part of a model receipt. */
export interface McpAppResult {
  _meta?: unknown;
  content: unknown[];
  mcpApp: {
    resourceUri: string;
    server: string;
    preferredModelDisplayMode?: 'inline' | 'fullscreen';
  };
  structuredContent?: unknown;
}
export interface McpDispatch {
  device?: {
    deviceId: string;
    workspaceId?: string;
    resolve: (invocation: DeviceMcpInvocation) => void;
  };
  /** Last complete, authorized catalog. A fresh server may expose a
   * different operation under the same name and accept the original args. */
  expectedSchema?: Record<string, unknown>;
  interaction?: McpInteraction;
  onAppResult?: (result: McpAppResult) => void;
  onProgress?: (progress: Progress) => void;
  requireReadOnly?: boolean;
  signal: AbortSignal;
}

export const maxCatalogPages = 64;
const maxCatalogBytes = 4 * 1024 * 1024;

/** The current SDK aggregates no-cursor calls internally, with listMaxPages
 * enforced there. Some compatible/older clients expose individual pages.
 * Publish only the complete bounded catalog in either case. */
export async function collectCatalog<T>(
  fetch: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
): Promise<T[]> {
  const seen = new Set<string>();
  const items: T[] = [];
  let cursor: string | undefined;
  let bytes = 0;
  for (let page = 0; page < maxCatalogPages; page++) {
    const result = await fetch(cursor);
    bytes += Buffer.byteLength(JSON.stringify(result));
    if (bytes > maxCatalogBytes) throw new Error('MCP catalog exceeds the byte limit');
    for (const item of result.items) items.push(item);
    cursor = result.nextCursor;
    if (cursor === undefined) return items;
    if (!cursor || seen.has(cursor))
      throw new Error('MCP catalog returned a repeated or invalid cursor');
    seen.add(cursor);
  }
  throw new Error('MCP catalog exceeded the page limit');
}
