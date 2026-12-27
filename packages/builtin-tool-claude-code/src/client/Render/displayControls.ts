import type { RenderDisplayControl } from '@lobechat/types';

import { ClaudeCodeApiName } from '../../types';
import { parseBrowserMcpApi } from '../Inspector/browserMcpLabels';
import {
  isLinearMcpApiName,
  LINEAR_MCP_PREFIX,
  LINEAR_MCP_TOOL_NAMES,
} from '../Inspector/linearMcpLabels';

/**
 * Per-APIName default display control for CC tool renders.
 *
 * CC doesn't ship a LobeChat manifest (its tools come from Anthropic tool_use
 * blocks at runtime), so the store's manifest-based `getRenderDisplayControl`
 * can't reach these. The builtin-tools aggregator exposes them via
 * `getBuiltinRenderDisplayControl` as a fallback.
 */
const FixedClaudeCodeRenderDisplayControls: Record<string, RenderDisplayControl> = {
  [ClaudeCodeApiName.Edit]: 'collapsed',
  // A message to a subagent is internal coordination, often a long English
  // prompt; the one-line "Message subagent <summary>" row is enough by default.
  [ClaudeCodeApiName.SendMessage]: 'collapsed',
  [ClaudeCodeApiName.TaskList]: 'expand',
  [ClaudeCodeApiName.TaskUpdate]: 'expand',
  [ClaudeCodeApiName.TodoWrite]: 'expand',
  [ClaudeCodeApiName.Write]: 'collapsed',
  ...Object.fromEntries(
    LINEAR_MCP_TOOL_NAMES.map((tool) => [`${LINEAR_MCP_PREFIX}${tool}`, 'expand']),
  ),
};

export const ClaudeCodeRenderDisplayControls: Record<string, RenderDisplayControl> = new Proxy(
  FixedClaudeCodeRenderDisplayControls,
  {
    get: (target, prop) => {
      if (typeof prop !== 'string') return undefined;
      return target[prop] || (isLinearMcpApiName(prop) ? 'expand' : undefined);
    },
  },
);

/** True once a tool_result carries at least one successfully uploaded image. */
const hasUploadedImage = (pluginState?: unknown): boolean => {
  const images = (pluginState as { images?: { url?: string }[] } | undefined)?.images;
  return !!images?.some((image) => !!image.url);
};

/**
 * True for Claude Code's plan-approval card: the `ExitPlanMode` permission
 * request rides the AskUserQuestion row, its plan in the request arguments.
 * Read from the arguments, which every execution path persists.
 */
export const isClaudeCodePlanApproval = (apiName: string, args?: string): boolean => {
  if (apiName !== ClaudeCodeApiName.AskUserQuestion || !args?.includes('"exitPlan"')) return false;
  try {
    return (
      (JSON.parse(args) as { claudeCodePermission?: { kind?: unknown } })?.claudeCodePermission
        ?.kind === 'exitPlan'
    );
  } catch {
    return false;
  }
};

/**
 * Display control for a CC tool, refined by the tool_result when the static map
 * alone can't decide.
 *
 * Two APIs are image-bearing, and for both the image IS the payload — so the
 * card opens itself rather than making the user unfold it:
 *
 *  - `Read` on an image file renders uploaded thumbnails; on anything else it's
 *    source text, which stays collapsed rather than dumping a file into the
 *    transcript.
 *  - the in-app browser's `screenshot` renders the captured page.
 *
 * Both gate on an actually-uploaded image: `pluginState` is undefined while the
 * call is in flight, and a failed upload leaves no `url` — in either case the
 * card would pop open empty, so it stays collapsed instead.
 */
export const resolveClaudeCodeRenderDisplayControl = (
  apiName: string,
  pluginState?: unknown,
  args?: string,
): RenderDisplayControl | undefined => {
  if (apiName === ClaudeCodeApiName.Read && hasUploadedImage(pluginState)) return 'expand';

  // The plan is part of the conversation: once answered (approved, or "keep
  // planning") it stays readable there instead of folding to a row.
  if (isClaudeCodePlanApproval(apiName, args)) return 'expand';

  if (parseBrowserMcpApi(apiName) === 'screenshot' && hasUploadedImage(pluginState))
    return 'expand';

  return ClaudeCodeRenderDisplayControls[apiName];
};
