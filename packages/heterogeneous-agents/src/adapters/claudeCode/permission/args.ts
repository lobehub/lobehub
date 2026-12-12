import type { HeteroPermissionMode } from '@lobechat/types';

import { ASK_USER_TOOL_FULL_NAME } from '../../../askUser/constants';
import { resolveClaudeCodePermissionMode } from './mode';

export { resolveClaudeCodePermissionMode } from './mode';

/**
 * Tools pre-approved for a root run with the lab off, where nobody can answer a
 * prompt. Never with a mode: an allow rule outlives a later switch to a
 * stricter mode (`set_permission_mode` keeps it), so it would silently approve
 * what the user then asked to be asked about.
 */
const ROOT_PRE_APPROVED_TOOLS = 'Bash,Read,Write,Edit,MultiEdit,WebSearch,mcp__*';

/**
 * Tools allowed in every mode whenever the host answers prompts. LobeHub's own
 * question tool already hands the decision to the user, so a permission prompt
 * before it would only ask them twice. Unlike `mcp__*` above, this rule
 * surviving a switch to a stricter mode is intended.
 */
export const CLAUDE_CODE_ALWAYS_ALLOWED_TOOLS = [ASK_USER_TOOL_FULL_NAME] as const;

/** Claude Code refuses `bypassPermissions` as root (a cloud sandbox). */
export const isRunningAsRoot = (): boolean => process.getuid?.() === 0;

/**
 * Claude Code permission flags for one spawn, shared by every CLI host
 * (desktop IPC, `lh hetero exec`).
 *
 * - No `mode` (a host that predates permission modes), or `bypassPermissions`:
 *   every action is allowed — `bypassPermissions`, or `acceptEdits` with the
 *   common tools pre-approved as root. Nothing asks the host, exactly as before
 *   the permission layer existed. Claude Code still asks for its own safety
 *   checks even in bypass (a removal it cannot rule out, say); with no prompt
 *   tool print mode turns that down itself and the model carries on another
 *   way, instead of a card holding an unattended run.
 * - With any other `mode`: Claude Code asks the host over stdio
 *   (`--permission-prompt-tool stdio`) whenever the mode wants a decision.
 *   `--allow-dangerously-skip-permissions` only PERMITS a later switch to
 *   `bypassPermissions` (the mode chip, approving a plan with "don't ask
 *   again"): without it Claude Code silently turns that switch into `default`.
 *   Root never gets it, since Claude Code refuses it there; root's stand-in
 *   for `bypassPermissions` is plain `acceptEdits`, asking before commands.
 *   LobeHub's question tool is allowed up front (`CLAUDE_CODE_ALWAYS_ALLOWED_TOOLS`).
 * - With a `mode` but no host to answer prompts (`hostPrompts: false`, e.g.
 *   the card bridge failed to start): fail closed. The mode still applies and
 *   print mode denies whatever it would have asked about; it never falls back
 *   to allowing everything.
 */
export const buildClaudeCodePermissionArgs = ({
  hostPrompts = true,
  isRoot = isRunningAsRoot(),
  mode,
}: {
  hostPrompts?: boolean;
  isRoot?: boolean;
  mode?: HeteroPermissionMode;
}): string[] => {
  if (!mode || mode === 'bypassPermissions') {
    return isRoot
      ? ['--permission-mode', 'acceptEdits', '--allowed-tools', ROOT_PRE_APPROVED_TOOLS]
      : ['--permission-mode', 'bypassPermissions'];
  }

  const resolved = resolveClaudeCodePermissionMode(mode, isRoot);
  if (!hostPrompts) return ['--permission-mode', resolved.mode];
  return [
    '--permission-mode',
    resolved.mode,
    '--allowed-tools',
    CLAUDE_CODE_ALWAYS_ALLOWED_TOOLS.join(','),
    '--permission-prompt-tool',
    'stdio',
    ...(isRoot ? [] : ['--allow-dangerously-skip-permissions']),
  ];
};
