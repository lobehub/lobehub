import type { HeterogeneousAgentSessionError } from '@lobechat/electron-client-ipc';
import { HeterogeneousAgentSessionErrorCode } from '@lobechat/electron-client-ipc';
import type { ChatTopicMetadata } from '@lobechat/types';

import {
  getHeteroSessionBindingKeyForWorkingDirectory,
  getHeteroSessionIdForWorkingDirectory,
  getHeteroSessionsInOtherWorkingDirectories,
  type HeteroSessionInOtherWorkingDirectory,
} from '@/helpers/heteroSessionByWorkingDirectory';

export type HeteroResumeBlockedReason = 'binding_changed' | 'cwd_changed' | 'missing_bound_cwd';

export interface HeteroResumeDecision {
  /** True when a saved cwd exists and disagrees with the current cwd. */
  cwdChanged: boolean;
  /** Why a saved session could not be resumed safely. */
  reason?: HeteroResumeBlockedReason;
  /** Binding key saved with the candidate session. Desktop main validates provider bindings. */
  resumeBindingKey?: string;
  /** Session id to resume with, or undefined when resume must be skipped. */
  resumeSessionId: string | undefined;
}

export const getNativeHeteroSessionBindingKey = (agentType: string): string =>
  `native:v1:${agentType}`;

/**
 * Decide whether we can safely resume a prior heterogeneous-agent session for
 * the current turn. Claude Code CLI (the current consumer) stores sessions
 * per-cwd under `~/.claude/projects/<encoded-cwd>/`, so resuming from a
 * different cwd blows up with "No conversation found with session ID".
 *
 * New topics keep a per-cwd session map so switching between worktrees can
 * restore that worktree's own CLI context. Legacy single-session topics still
 * resume only when the topic's bound `workingDirectory` is present AND equals
 * the current cwd. Legacy topics with no workingDirectory are reset — we have
 * no way to verify them, and silently passing a stale id is exactly what caused
 * the original failure.
 */
export const resolveHeteroResume = (
  metadata: ChatTopicMetadata | undefined,
  currentWorkingDirectory: string | undefined,
  options?: {
    /** Known binding identity for native subscription auth. */
    currentBindingKey?: string;
    /** Provider bindings are resolved authoritatively by Desktop main. */
    providerBinding?: boolean;
  },
): HeteroResumeDecision => {
  const savedSessionId = metadata?.heteroSessionId;
  const savedCwd = metadata?.workingDirectory;
  const cwd = currentWorkingDirectory ?? '';
  const scopedSessionId = getHeteroSessionIdForWorkingDirectory(metadata, cwd);
  const scopedBindingKey = getHeteroSessionBindingKeyForWorkingDirectory(metadata, cwd);

  const resolveBinding = (
    sessionId: string,
    savedBindingKey: string | undefined,
  ): HeteroResumeDecision => {
    if (options?.providerBinding) {
      return {
        cwdChanged: false,
        resumeBindingKey: savedBindingKey,
        resumeSessionId: sessionId,
      };
    }

    // A missing key predates binding identity tracking. Native runs grandfather
    // that session regardless of the Labs flag; provider-bound runs take the
    // branch above and let Desktop main reject a missing or changed key.
    if (!savedBindingKey) {
      return {
        cwdChanged: false,
        resumeSessionId: sessionId,
      };
    }

    // A saved provider key still cannot resume under native subscription auth.
    if (!options?.currentBindingKey || savedBindingKey !== options.currentBindingKey) {
      return {
        cwdChanged: false,
        reason: 'binding_changed',
        resumeSessionId: undefined,
      };
    }

    return {
      cwdChanged: false,
      resumeBindingKey: savedBindingKey,
      resumeSessionId: sessionId,
    };
  };

  if (scopedSessionId) {
    return resolveBinding(scopedSessionId, scopedBindingKey);
  }

  if (!savedSessionId) {
    return {
      cwdChanged: false,
      resumeSessionId: undefined,
    };
  }

  if (savedCwd === undefined) {
    return {
      cwdChanged: true,
      reason: 'missing_bound_cwd',
      resumeSessionId: undefined,
    };
  }

  if (savedCwd !== cwd) {
    return {
      cwdChanged: true,
      reason: 'cwd_changed',
      resumeSessionId: undefined,
    };
  }

  return resolveBinding(savedSessionId, metadata?.heteroSessionBindingKey);
};

/**
 * {@link resolveHeteroResume}, falling back to a session the topic holds
 * elsewhere when it has none of its own for the current cwd: first the one a
 * machine move left behind (`heteroSessionCarryover`), then one it ran under
 * another directory on this machine.
 *
 * Which agents resume them:
 * - Claude Code resumes either: Desktop main rebuilds the transcript from the
 *   conversation under the current cwd before `--resume`, so the old session
 *   id works in a directory (or on a machine) that never ran it.
 * - Codex resumes one from another directory here: its rollouts live under
 *   `CODEX_HOME`, not per cwd, and `exec -C <cwd> resume` moves the thread to
 *   the new directory. A machine move's session is not on this machine.
 * - Every other agent, and Codex after a machine move, gets no session id and
 *   starts fresh; the executor hands it the recent turns instead
 *   (`hasHistoryElsewhere`), so neither case reports a cwd reset.
 */
export const resolveHeteroResumeWithCarryover = (
  metadata: ChatTopicMetadata | undefined,
  currentWorkingDirectory: string | undefined,
  options: Parameters<typeof resolveHeteroResume>[2] & {
    /** The agent about to run; absent resolves only the current cwd's own session. */
    agentType: string | undefined;
    /**
     * Session of the topic's latest agent reply (`getLatestHeteroSessionId`).
     * Picks which other directory's session holds the latest turns; without
     * it, only a topic with a single such session resumes one.
     */
    latestSessionId?: string;
  },
): HeteroResumeDecision => {
  const decision = resolveHeteroResume(metadata, currentWorkingDirectory, options);
  if (decision.resumeSessionId || !options.agentType) return decision;

  const carryover = metadata?.heteroSessionCarryover;
  const carriedSessionId = carryover
    ? (getHeteroSessionIdForWorkingDirectory(carryover, carryover.workingDirectory) ??
      carryover.heteroSessionId)
    : undefined;
  const candidates = carriedSessionId
    ? [
        {
          bindingKey:
            getHeteroSessionBindingKeyForWorkingDirectory(carryover, carryover?.workingDirectory) ??
            carryover?.heteroSessionBindingKey,
          sessionId: carriedSessionId,
        },
      ]
    : pickLatestSession(
        getHeteroSessionsInOtherWorkingDirectories(metadata, currentWorkingDirectory),
        options.latestSessionId,
      );
  if (candidates === undefined) return decision;
  // From here the executor hands a run that resumes nothing the recent turns.
  const handedHistory: HeteroResumeDecision =
    decision.reason === 'binding_changed' ? decision : { ...decision, cwdChanged: false };

  const canResume =
    options.agentType === 'claude-code' || (options.agentType === 'codex' && !carriedSessionId);
  // An agent that cannot resume these still sees the recent turns.
  if (!canResume) return handedHistory;

  // Checked as if the session belonged to the current cwd: it is rebuilt or
  // moved there, so only the auth binding can still refuse it.
  for (const { bindingKey, sessionId } of candidates) {
    const restored = resolveHeteroResume(
      {
        heteroSessionBindingKey: bindingKey,
        heteroSessionId: sessionId,
        workingDirectory: currentWorkingDirectory ?? '',
      },
      currentWorkingDirectory,
      options,
    );
    if (restored.resumeSessionId) return restored;
  }
  return handedHistory;
};

/**
 * The other directory's session that holds the topic's latest turns, as a
 * one-item list; an empty list when none can be told apart, so the run starts
 * fresh with the recent turns instead of resuming a stale session (a stale
 * Claude Code transcript still on disk is not rebuilt, and a Codex thread
 * never is). `undefined` when the topic has no session elsewhere at all.
 */
const pickLatestSession = (
  sessions: HeteroSessionInOtherWorkingDirectory[],
  latestSessionId: string | undefined,
): HeteroSessionInOtherWorkingDirectory[] | undefined => {
  if (sessions.length === 0) return;
  if (latestSessionId) return sessions.filter((session) => session.sessionId === latestSessionId);
  return sessions.length === 1 ? sessions : [];
};

/** Session errors a fresh (non-resumed) CLI session recovers from. */
export const isRecoverableResumeError = (
  error: unknown,
): error is HeterogeneousAgentSessionError & {
  code:
    | typeof HeterogeneousAgentSessionErrorCode.ResumeCwdMismatch
    | typeof HeterogeneousAgentSessionErrorCode.ResumeThreadNotFound;
} => {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;

  return (
    error.code === HeterogeneousAgentSessionErrorCode.ResumeCwdMismatch ||
    error.code === HeterogeneousAgentSessionErrorCode.ResumeThreadNotFound
  );
};
