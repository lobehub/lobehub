import type {
  CodexCollaborationMode,
  HeteroBrainExecTarget,
  HeteroBuiltinTools,
  HeteroCallerTool,
  HeteroHandToolsMode,
  HeteroPermissionMode,
} from '@lobechat/types';

import { buildHeterogeneousPrompt } from './promptEngine';

/**
 * Image attachment reference carried through the hetero dispatch protocols
 * (gateway `agent_run_request`, sandbox runner). The URL must be fetchable by
 * the executing CLI (e.g. a signed S3 URL) — `lh hetero exec` resolves it via
 * `normalizeImage` into base64 (Claude Code) or a materialized file path
 * (Codex `--image`).
 */
export interface HeteroExecImageRef {
  /** Stable file id, forwarded into the image source for cache dedupe. */
  id?: string;
  /** Resolved URL the executing CLI can fetch. */
  url: string;
}

/**
 * Build the `--input-json` stdin payload for a dispatched `lh hetero exec`
 * run. Shared by every dispatch site (desktop `spawnLhHeteroExec`, the
 * `lh connect` daemon's agent-run handler, and the server sandbox runner) so
 * the payload shape can't drift between them.
 *
 * Plain prompt with no context/images stays a JSON string (the historical
 * shape); anything richer becomes a content-block array, which
 * `lh hetero exec` coerces via `coerceJsonPrompt` — systemContext first, then
 * the user prompt, then image blocks. Resume recovery adds a backwards-
 * compatible `{ content, resumeFallback }` envelope: old CLIs unwrap `content`
 * and run the primary prompt, while new CLIs reserve `resumeFallback` for a
 * retry after native resume fails.
 *
 * `isNewSession` is the caller's own `!resumeSessionId`. The fallback prompt is
 * always a new session by definition — it exists precisely because native
 * resume failed and the CLI is starting the agent from scratch — so it carries
 * session-scoped context regardless of what the primary attempt got.
 *
 * `permissionMode` (Claude Code) rides the same
 * envelope for the same reason: an `lh` that predates it unwraps `content` and
 * keeps allowing everything, rather than failing on an unknown flag. The
 * Codex Plan switch (`collaborationMode`) rides it for the same reason, and
 * so does `systemPrompt`, which an older `lh` drops: the agent then runs on
 * its own system prompt alone, as before. `denyToolPermissions` rides it too;
 * an older `lh` drops it and keeps raising permission cards. `runtimePrompt`
 * leaves the `lh` guide out of the prompt here and tells `lh` to load no guide
 * skill either; an older `lh` drops it and still loads the Claude Code skill.
 */
export const buildHeteroExecStdinPayload = (params: {
  /** Brain-Hand `lh device exec` mode target; keeps native harness in scratch cwd. */
  brainExec?: HeteroBrainExecTarget;
  builtinTools?: HeteroBuiltinTools;
  callerTools?: HeteroCallerTool[];
  collaborationMode?: CodexCollaborationMode;
  /** Claude Code: deny tool permission requests instead of raising cards. */
  denyToolPermissions?: boolean;
  /** Brain-Hand proxy mode: locks down local tools and mounts Hand MCP tools. */
  handTools?: HeteroHandToolsMode;
  imageList?: HeteroExecImageRef[];
  isNewSession?: boolean;
  permissionMode?: HeteroPermissionMode;
  prompt: string;
  resumeFallbackSystemContext?: string;
  runtimePrompt?: 'none';
  systemContext?: string;
  /**
   * Appended to the agent's own system prompt (`SpawnAgentOptions.systemPrompt`),
   * unlike `systemContext`, which opens the user's turn.
   */
  systemPrompt?: string;
}): string => {
  const {
    brainExec,
    builtinTools,
    callerTools,
    collaborationMode,
    denyToolPermissions,
    handTools,
    imageList = [],
    isNewSession,
    permissionMode,
    prompt,
    resumeFallbackSystemContext,
    runtimePrompt,
    systemContext,
    systemPrompt,
  } = params;
  const lobeHubCli = builtinTools !== 'none' && !handTools && runtimePrompt !== 'none';
  const blocks = buildHeterogeneousPrompt({
    imageList,
    isNewSession,
    lobeHubCli,
    prompt,
    systemContext,
  });

  if (
    resumeFallbackSystemContext !== undefined ||
    permissionMode ||
    collaborationMode ||
    systemPrompt ||
    denyToolPermissions ||
    brainExec ||
    builtinTools ||
    handTools ||
    runtimePrompt ||
    callerTools?.length
  ) {
    return JSON.stringify({
      ...(brainExec && { brainExec }),
      ...(builtinTools && { builtinTools }),
      ...(callerTools?.length && { callerTools }),
      ...(collaborationMode && { collaborationMode }),
      content: blocks,
      ...(denyToolPermissions && { denyToolPermissions: true }),
      ...(handTools && { handTools }),
      ...(permissionMode && { permissionMode }),
      resumeFallback:
        resumeFallbackSystemContext === undefined
          ? undefined
          : buildHeterogeneousPrompt({
              imageList,
              isNewSession: true,
              lobeHubCli,
              prompt,
              systemContext: resumeFallbackSystemContext,
            }),
      ...(runtimePrompt && { runtimePrompt }),
      ...(systemPrompt && { systemPrompt }),
    });
  }

  if (blocks.length === 1 && blocks[0].type === 'text' && blocks[0].text === prompt) {
    return JSON.stringify(prompt);
  }

  return JSON.stringify(blocks);
};
