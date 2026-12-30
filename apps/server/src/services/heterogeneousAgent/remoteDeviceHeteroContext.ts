import {
  formatUncommittedChangesContext,
  type UncommittedChanges,
} from '@/helpers/uncommittedChanges';

import type { ConversationHistoryEntry } from './cloudHeteroContext';
import type { UnansweredUserTurn } from './unansweredUserTurns';
import { formatUnansweredUserTurns } from './unansweredUserTurns';

/**
 * Builds the system context injected before every user prompt for hetero runs
 * dispatched to a **remote device** (`lh connect`), as opposed to a cloud
 * sandbox.
 *
 * Unlike {@link buildCloudHeteroContext}, this deliberately strips all the
 * cloud-sandbox boilerplate (ephemeral `/workspace`, pre-cloned repo list,
 * "commit-or-lose-your-work" warnings, injected GITHUB_TOKEN). None of that
 * applies to a device run, so injecting it would actively mislead the agent.
 *
 * What remains is only what's genuinely useful on a device:
 * - the agent-level static context (workspace conventions / rules),
 * - the agent's learned expertise, when the session starts fresh,
 * - the selected git worktree, which is not the process cwd,
 * - someone's uncommitted work in the working directory, to be left alone, and
 * - prior conversation turns when a session is resumed without a native session
 *   file.
 *
 * Returns `undefined` when there's nothing meaningful to inject, so the caller
 * can omit the extra content block entirely.
 */
export function buildRemoteDeviceHeteroContext(params: {
  /**
   * The topic's selected worktree (`workingDirectoryConfig.git.activeWorktree`)
   * and the source repo the CLI is spawned in. The spawn cwd stays on the source
   * so the CLI's per-cwd session survives, which leaves this as the only way the
   * agent learns where the conversation's work lives.
   */
  activeWorktree?: { path: string; sourceDirectory?: string };
  /** Static systemContext from HeterogeneousProviderConfig.systemContext (agent-level). */
  agentSystemContext?: string;
  /**
   * Recent conversation turns to inject when resuming a session whose native
   * context is unavailable (e.g. a fresh CLI process on the device).
   */
  conversationHistory?: ConversationHistoryEntry[];
  /**
   * The agent's learned expertise (`buildHeteroExpertiseContext`). Only for a
   * session that starts fresh, as with {@link buildCloudHeteroContext}.
   */
  expertiseContext?: string;
  /** Repositories selected on the topic, not paths on the device. */
  repos?: string[];
  /** User messages a resumed session may have missed (see `collectUnansweredUserTurns`). */
  unansweredUserTurns?: UnansweredUserTurn[];
  /**
   * The working directory is a git repository holding uncommitted changes the
   * run did not make (`readUncommittedChanges`): the agent works in a worktree
   * of its own instead of on top of them.
   */
  uncommittedChanges?: UncommittedChanges;
  /**
   * Hand device workspace instructions and local/project skills injected for a
   * Brain-Hand run (fresh sessions and resume fallback, or explicitly selected
   * skills on a resumed turn).
   */
  workspaceContext?: string;
}): string | undefined {
  const {
    activeWorktree,
    agentSystemContext,
    conversationHistory,
    expertiseContext,
    unansweredUserTurns,
    uncommittedChanges,
    workspaceContext,
  } = params;

  const parts: string[] = [];

  // --- Agent-level static context (highest priority, goes first) ---
  if (agentSystemContext?.trim()) {
    parts.push(agentSystemContext.trim());
  }

  // --- Learned expertise (fresh sessions only) ---
  if (expertiseContext?.trim()) parts.push(expertiseContext.trim());

  // --- Hand device workspace instructions & skills (Brain-Hand runs) ---
  if (workspaceContext?.trim()) parts.push(workspaceContext.trim());

  const repos = params.repos?.flatMap((repo) => {
    const match = /^(?:https:\/\/github\.com\/)?([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(repo);
    return match ? [match[1]] : [];
  });
  if (repos?.length) {
    parts.push(
      `Selected GitHub repositories: ${repos.join(', ')}. These names are not local paths. For a requested checkout, use git in this device's working directory with access authorized on this device. Check the remote and HEAD before using an existing checkout.`,
    );
  }

  // --- Selected worktree ---
  // The server cannot see the device's filesystem, so the agent is the one to
  // check that the worktree still exists (it may have removed it last turn).
  if (activeWorktree && activeWorktree.path !== activeWorktree.sourceDirectory) {
    const { path, sourceDirectory } = activeWorktree;
    const fallback = sourceDirectory ? ` If it no longer exists, work in ${sourceDirectory}.` : '';
    parts.push(
      `<active_worktree>\nThis conversation's selected git worktree is ${path}. Your process starts in the source repository, so read, edit and run git commands in the worktree.${fallback}\n</active_worktree>`,
    );
  }

  // --- Someone's uncommitted work in the working directory ---
  if (uncommittedChanges) parts.push(formatUncommittedChangesContext(uncommittedChanges));

  // --- Previous conversation context (injected when session was reset) ---
  // Mirrors buildCloudHeteroContext truncation: user 1 KB, assistant 2 KB.
  if (conversationHistory && conversationHistory.length > 0) {
    const USER_MAX = 1024;
    const ASST_MAX = 2048;
    const entries = conversationHistory.map((entry) => {
      const limit = entry.role === 'user' ? USER_MAX : ASST_MAX;
      const body =
        entry.content.length > limit
          ? `${entry.content.slice(0, limit)}… [truncated]`
          : entry.content;
      return `<${entry.role}>\n${body}\n</${entry.role}>`;
    });
    parts.push(`<previous_conversation>\n${entries.join('\n')}\n</previous_conversation>`);
  }

  const unanswered = formatUnansweredUserTurns(unansweredUserTurns);
  if (unanswered) parts.push(unanswered);

  return parts.length > 0 ? parts.join('\n\n') : undefined;
}
