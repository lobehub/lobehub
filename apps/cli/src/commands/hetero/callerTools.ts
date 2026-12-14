import {
  type CallerToolBridge,
  type CallerToolImage,
  DEFAULT_CALLER_TOOL_TIMEOUT_MS,
} from '@lobechat/heterogeneous-agents/builtinMcp';
import type { HeteroBuiltinTools, HeteroCallerTool } from '@lobechat/types';

interface CallerToolSettings {
  builtinTools?: HeteroBuiltinTools;
  callerTools?: HeteroCallerTool[];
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

// Only Claude Code can be held to the caller's tools: Qoder has no switch for
// its own, and every other runtime would run without them.
export const supportsCallerTools = (agentType: string, settings: CallerToolSettings) =>
  agentType === 'claude-code' ||
  (!settings.callerTools?.length && settings.builtinTools !== 'none');

// Disabling slash commands also keeps the `lh` guide plugin out: with no
// shell, the agent could not run `lh` anyway.
export const callerToolSpawnArgs = (agentType: string, settings: CallerToolSettings): string[] =>
  agentType === 'claude-code' && settings.builtinTools === 'none'
    ? ['--tools', '', '--strict-mcp-config', '--disable-slash-commands']
    : [];

// Claude Code ends an MCP call at MCP_TOOL_TIMEOUT; it has to outlast the
// bridge's own wait so the model reads the bridge's timeout message instead.
export const callerToolSpawnEnv = (
  agentType: string,
  settings: CallerToolSettings,
): Record<string, string> =>
  agentType === 'claude-code' && settings.callerTools?.length
    ? { MCP_TOOL_TIMEOUT: String(DEFAULT_CALLER_TOOL_TIMEOUT_MS + 60_000) }
    : {};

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
