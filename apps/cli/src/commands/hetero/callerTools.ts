import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  type CallerToolBridge,
  type CallerToolImage,
  DEFAULT_CALLER_TOOL_TIMEOUT_MS,
  HAND_MCP_TOOL_TIMEOUT_MS,
} from '@lobechat/heterogeneous-agents/builtinMcp';
import type { HeteroBuiltinTools, HeteroCallerTool, HeteroHandToolsMode } from '@lobechat/types';

interface CallerToolSettings {
  builtinTools?: HeteroBuiltinTools;
  callerTools?: HeteroCallerTool[];
  handTools?: HeteroHandToolsMode;
}

export interface CallerToolResponseData {
  cancelled?: boolean;
  images?: Array<{ mimeType?: string; url: string }>;
  output?: string;
  toolCallId: string;
}

type FetchImage = (
  url: string,
) => Promise<Pick<Response, 'ok'> & Partial<Pick<Response, 'arrayBuffer' | 'headers' | 'status'>>>;

// Only Claude Code can be held to the caller's tools or locked down for
// Brain-Hand MCP proxy execution: every other runtime has no switch to strip
// all built-in local tools.
export const supportsCallerTools = (agentType: string, settings: CallerToolSettings) =>
  agentType === 'claude-code' ||
  (!settings.callerTools?.length && settings.builtinTools !== 'none' && !settings.handTools);

// Disabling slash commands also keeps the `lh` guide plugin out: with no
// shell, the agent could not run `lh` anyway. Brain-Hand mode additionally
// passes `--setting-sources ""` so host/project settings and CLAUDE.md files
// on the Brain are never loaded.
export const callerToolSpawnArgs = (agentType: string, settings: CallerToolSettings): string[] => {
  if (agentType !== 'claude-code') return [];
  if (settings.handTools) {
    return [
      '--tools',
      '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--setting-sources',
      '',
    ];
  }
  if (settings.builtinTools === 'none') {
    return ['--tools', '', '--strict-mcp-config', '--disable-slash-commands'];
  }
  return [];
};

// Claude Code ends an MCP call at MCP_TOOL_TIMEOUT; it has to outlast the
// bridge's own wait (or the 600s max shell wait of Brain-Hand run_command)
// so the model reads the tool's timeout message instead.
export const callerToolSpawnEnv = (
  agentType: string,
  settings: CallerToolSettings,
): Record<string, string> => {
  if (agentType !== 'claude-code') return {};
  if (settings.handTools) {
    return {
      MCP_TOOL_TIMEOUT: String(
        Math.max(HAND_MCP_TOOL_TIMEOUT_MS, DEFAULT_CALLER_TOOL_TIMEOUT_MS + 60_000),
      ),
    };
  }
  if (settings.callerTools?.length) {
    return { MCP_TOOL_TIMEOUT: String(DEFAULT_CALLER_TOOL_TIMEOUT_MS + 60_000) };
  }
  return {};
};

/**
 * Isolated empty working directory for Brain-Hand runs on Claude Code.
 * Deterministic per topic so `--resume <sessionId>` resolves the same Claude
 * Code project transcript across turns, while keeping host files, `.claude/`,
 * and `CLAUDE.md` completely out of reach.
 */
export const resolveBrainScratchCwd = (topicId?: string): string => {
  const safeSegment = topicId ? topicId.replaceAll(/[^a-zA-Z0-9_-]/g, '_') : 'default';
  const dir = path.join(os.tmpdir(), 'lobe-brain-cwd', safeSegment);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  return dir;
};

const downloadImage = async (
  fetchImage: FetchImage,
  image: { mimeType?: string; url: string },
): Promise<CallerToolImage | undefined> => {
  try {
    const res = await fetchImage(image.url);
    if (!res.ok || !res.arrayBuffer) return;
    const data = Buffer.from(await res.arrayBuffer()).toString('base64');
    const mimeType = image.mimeType ?? res.headers?.get('content-type') ?? 'image/png';
    return { data, mimeType };
  } catch {
    return;
  }
};

export const resolveCallerToolResponse = async (
  bridge: CallerToolBridge,
  data: CallerToolResponseData,
  fetchImage: FetchImage = fetch,
) => {
  // The producer's own report of a call it gave up on comes back on the stream too.
  if (data.cancelled) return;
  const downloaded = await Promise.all(
    (data.images ?? []).map((image) => downloadImage(fetchImage, image)),
  );
  const images = downloaded.filter((image): image is CallerToolImage => !!image);
  const missing = downloaded.length - images.length;
  bridge.resolve(data.toolCallId, {
    images,
    output:
      missing > 0
        ? `${data.output ?? ''}\n\n(${missing} image(s) the caller attached could not be downloaded.)`
        : (data.output ?? ''),
  });
};
