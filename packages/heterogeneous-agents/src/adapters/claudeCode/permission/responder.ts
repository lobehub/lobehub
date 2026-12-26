import type { AgentInterventionInteractionKind } from '@lobechat/agent-gateway-client';
import type { HeteroPermissionMode } from '@lobechat/types';
import { isHeteroPermissionMode } from '@lobechat/types';

import type { AskUserBridge, InterventionAnswer } from '../../../askUser/AskUserBridge';
import {
  type ClaudeCodeControlRequest,
  type ClaudeCodeControlRequestHandle,
  type ClaudeCodeLiveInput,
  CONTROL_REQUEST_HOST_META,
} from '../liveInput';
import { resolveClaudeCodePermissionMode } from './args';
import {
  buildClaudeCodePermissionIntervention,
  CLAUDE_CODE_PERMISSION_NOTE_KEY,
  CLAUDE_CODE_PERMISSION_OPTION,
  type ClaudeCodePermissionInterventionArgs,
  type ClaudeCodePermissionRequest,
  type ClaudeCodePermissionResult,
  claudeCodePermissionToolCallId,
  parseClaudeCodePermissionRequest,
  resolveClaudeCodePermissionDecision,
} from './request';

/** Raises one card and waits for the user's answer. */
export type ClaudeCodePermissionAsk = (intervention: {
  arguments: unknown;
  interactionKind: AgentInterventionInteractionKind;
  toolCallId: string;
}) => Promise<InterventionAnswer>;

/**
 * Ask through an `AskUserBridge` without a deadline: a permission request waits
 * for the user however long it takes (stopping the run ends it).
 */
export const askThroughBridge =
  (bridge: AskUserBridge): ClaudeCodePermissionAsk =>
  (intervention) =>
    bridge.pending(intervention, { timeoutMs: Number.POSITIVE_INFINITY });

/**
 * The reason a run nobody may approve for gives Claude Code with each denial.
 * Claude Code reads a denial that carries a note as "carry on another way"
 * (see `resolveClaudeCodePermissionDecision`), where a bare one stops the turn.
 */
export const UNATTENDED_PERMISSION_DENIAL_NOTE =
  'this run serves a visitor of a shared agent, and nobody can approve actions on this machine for them. Do it another way that needs no approval, or tell the visitor what you could not do.';

/** Plan approvals that would widen what Claude Code may do without asking. */
const WIDENING_PLAN_APPROVALS = new Set<string>([
  CLAUDE_CODE_PERMISSION_OPTION.approveAcceptEdits,
  CLAUDE_CODE_PERMISSION_OPTION.approveAuto,
  CLAUDE_CODE_PERMISSION_OPTION.approveBypass,
]);

/**
 * Deny every tool permission request with {@link UNATTENDED_PERMISSION_DENIAL_NOTE}
 * instead of raising a card. A share visitor's run executes on the agent
 * owner's machine, so a visitor must not approve actions there, and the owner
 * is not watching: a card would hold the run until someone stopped it.
 *
 * Plan mode switches still go to `ask`: they act on nothing outside the
 * session. A plan approval, though, may switch the session's permission mode,
 * so the card offers only "ask before each edit" (whose asks are then denied
 * here), and any wider answer is read as that one.
 */
export const denyToolPermissions =
  (ask: ClaudeCodePermissionAsk): ClaudeCodePermissionAsk =>
  async (intervention) => {
    const args = intervention.arguments as ClaudeCodePermissionInterventionArgs | undefined;
    const permission = args?.claudeCodePermission;
    if (permission?.kind === 'tool') {
      return {
        result: {
          decision: CLAUDE_CODE_PERMISSION_OPTION.deny,
          [CLAUDE_CODE_PERMISSION_NOTE_KEY]: UNATTENDED_PERMISSION_DENIAL_NOTE,
        },
      };
    }
    if (!args || permission?.kind !== 'exitPlan') return ask(intervention);

    const narrow = <T>(ids: T[], id: (item: T) => string) =>
      ids.filter((item) => !WIDENING_PLAN_APPROVALS.has(id(item)));
    const answer = await ask({
      ...intervention,
      arguments: {
        ...args,
        claudeCodePermission: { ...permission, options: narrow(permission.options, (o) => o) },
        questions: args.questions.map((q) => ({ ...q, options: narrow(q.options, (o) => o.id) })),
      },
    });
    if (answer.cancelled || typeof answer.result !== 'object' || !answer.result) return answer;
    const keepAsking = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(keepAsking)
        : typeof value === 'string' && WIDENING_PLAN_APPROVALS.has(value)
          ? CLAUDE_CODE_PERMISSION_OPTION.approveDefault
          : value;
    const result = Object.fromEntries(
      Object.entries(answer.result).map(([key, value]) => [key, keepAsking(value)]),
    );
    return { ...answer, result };
  };

/**
 * Answer one permission request: raise its card, wait, and turn the answer into
 * Claude Code's decision. Shared by the stdio responder and the SDK's
 * `canUseTool`, so both paths decide alike.
 */
export const decideClaudeCodePermission = async (
  request: ClaudeCodePermissionRequest,
  ask: ClaudeCodePermissionAsk,
  { isRoot = false }: { isRoot?: boolean } = {},
): Promise<ClaudeCodePermissionResult> => {
  const intervention = buildClaudeCodePermissionIntervention(request, { isRoot });
  let answer: InterventionAnswer;
  try {
    answer = await ask(intervention);
  } catch {
    answer = { cancelled: true, cancelReason: 'session_ended' };
  }
  return resolveClaudeCodePermissionDecision(request, answer, { isRoot });
};

/** The slice of a live Claude Code stdin the responder writes through. */
export interface ClaudeCodePermissionTransport {
  respondToControlRequest: (requestId: string, response: Record<string, unknown>) => boolean;
  subscribe: (listener: (message: unknown) => void) => () => void;
}

export interface ClaudeCodePermissionResponderOptions {
  ask: ClaudeCodePermissionAsk;
  /** Withdraw a card Claude Code no longer waits for (`control_cancel_request`). */
  cancel?: (toolCallId: string) => void;
  isRoot?: boolean;
}

/**
 * Host side of `--permission-prompt-tool stdio`: answers every `can_use_tool`
 * control request Claude Code writes to stdout with a `control_response` on
 * stdin, after the user decides on a card.
 *
 * @returns a detach function
 */
export const attachClaudeCodePermissionResponder = (
  transport: ClaudeCodePermissionTransport,
  { ask, cancel, isRoot = false }: ClaudeCodePermissionResponderOptions,
): (() => void) =>
  transport.subscribe((message) => {
    const record = message as { request_id?: unknown; type?: unknown } | undefined;
    if (record?.type === 'control_cancel_request' && typeof record.request_id === 'string') {
      cancel?.(claudeCodePermissionToolCallId(record.request_id));
      return;
    }

    const request = parseClaudeCodePermissionRequest(message);
    if (!request) return;
    void decideClaudeCodePermission(request, ask, { isRoot }).then((decision) => {
      transport.respondToControlRequest(request.requestId, {
        ...decision,
        ...(request.toolUseId && { toolUseID: request.toolUseId }),
      });
    });
  });

/**
 * The `set_permission_mode` control request for a mode the user picked mid-run,
 * adjusted to what Claude Code can run (root has no `bypassPermissions`).
 */
export const buildSetPermissionModeRequest = (
  mode: HeteroPermissionMode,
  isRoot?: boolean,
): {
  [CONTROL_REQUEST_HOST_META]: { requestedMode: HeteroPermissionMode };
  mode: HeteroPermissionMode;
  subtype: 'set_permission_mode';
} => ({
  // The pick itself, for the host's mode report; never sent to Claude Code.
  [CONTROL_REQUEST_HOST_META]: { requestedMode: mode },
  mode: resolveClaudeCodePermissionMode(mode, isRoot).mode,
  subtype: 'set_permission_mode',
});

/** Why a session launched without approval prompts refuses a stricter mode. */
export const PROMPTLESS_MODE_SWITCH_REFUSAL =
  'This run started in bypassPermissions without approval prompts, so it cannot switch to a mode that asks; the new mode applies from the next message.';

/**
 * Whether a session launched without approval prompts (a bypass pick, see
 * `buildClaudeCodePermissionArgs`) can take `requested` mid-run. Prompts are
 * fixed at launch, so any mode that asks would deny every ask on its own, and
 * as root the pre-approved tools would outlive the switch and allow what the
 * user asked to be asked about. Such a switch is refused; the topic keeps the
 * pick for its next run.
 *
 * @returns the refusal reason, or undefined when the switch is fine
 */
export const refusePromptlessModeSwitch = (requested: HeteroPermissionMode): string | undefined =>
  requested === 'bypassPermissions' ? undefined : PROMPTLESS_MODE_SWITCH_REFUSAL;

/**
 * Refuse mid-run switches a CLI session launched in `launchMode` cannot honour
 * (see {@link refusePromptlessModeSwitch}). A no-op unless it launched in bypass.
 */
export const guardPromptlessModeSwitches = (
  live: Pick<ClaudeCodeLiveInput, 'guardControlRequests'>,
  launchMode: HeteroPermissionMode | undefined,
): void => {
  if (launchMode !== 'bypassPermissions') return;
  live.guardControlRequests((request, meta) => {
    if (request.subtype !== 'set_permission_mode') return;
    const requested = meta?.requestedMode ?? (request as { mode?: unknown }).mode;
    return isHeteroPermissionMode(requested)
      ? refusePromptlessModeSwitch(requested)
      : PROMPTLESS_MODE_SWITCH_REFUSAL;
  });
};

/** How long Claude Code gets to confirm a mode switch. */
export const SET_PERMISSION_MODE_TIMEOUT_MS = 10_000;

/**
 * Switch a live CLI session's mode: write `set_permission_mode` into its stdin
 * and wait for Claude Code to confirm. The mode report follows on stdout.
 *
 * @param send Writes a control request; `undefined` once input has closed.
 * @returns the mode Claude Code switched to
 * @throws When input is closed, Claude Code refuses or never answers, or `signal` aborts.
 */
export const setClaudeCodePermissionMode = async (
  send: (request: ClaudeCodeControlRequest) => ClaudeCodeControlRequestHandle | undefined,
  mode: HeteroPermissionMode,
  {
    isRoot,
    signal,
    timeoutMs = SET_PERMISSION_MODE_TIMEOUT_MS,
  }: { isRoot?: boolean; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<HeteroPermissionMode> => {
  const request = buildSetPermissionModeRequest(mode, isRoot);
  const sent = send(request);
  if (!sent) throw new Error('The Claude Code session no longer takes input');

  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const cutOff = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('Claude Code did not confirm the mode switch in time')),
      timeoutMs,
    );
    onAbort = () => reject(new Error('The run ended before Claude Code confirmed the mode'));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const answer = await Promise.race([sent.response, cutOff]);
    if (answer.subtype === 'error') throw new Error(answer.error);
    return request.mode;
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
};
