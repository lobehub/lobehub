import type {
  QuotaAccountIdentity,
  SubscriptionAccountRouting,
} from '@lobechat/heterogeneous-agents/quota';
import { pickClaudeCodeLogin } from '@lobechat/heterogeneous-agents/quota';
import { readCodexAccountIdentity } from '@lobechat/heterogeneous-agents/quota-sampler';

/**
 * Inherited env keys Codex would sign in with ahead of `auth.json`. A run the
 * pool routed to a subscription account must not inherit them, or it would
 * spend that key instead of the account the pool chose.
 */
export const CODEX_ROUTED_RUN_UNSET_ENV = ['CODEX_API_KEY', 'OPENAI_API_KEY'] as const;

export type CodexAccountCheck =
  { kind: 'spawn'; unsetEnv: readonly string[] } | { kind: 'reject'; reason: string };

export interface CheckCodexAccountDeps {
  /** The login Codex spawns with on this device; `null` when it has none. */
  readIdentity: () => Promise<QuotaAccountIdentity | null>;
}

const notSignedIn = (name: string, current: QuotaAccountIdentity | null): CodexAccountCheck => {
  const signedIn = current?.email ?? current?.externalAccountId;
  return {
    kind: 'reject',
    reason: `This device is not signed in to the Codex account ${name}${signedIn ? ` (it is signed in to ${signedIn})` : ''}. Sign in to it with \`codex login\` on this device, or remove the device from the account pool.`,
  };
};

/**
 * Check the account the server routed a Codex run to against the one login
 * this device holds (`$CODEX_HOME/auth.json`). Unlike Claude Code there is
 * no other login to switch to: a pinned account the device is not signed in
 * to rejects the run rather than spending another account's quota. Balanced
 * routing with none of its accounts here keeps the device's login, as Claude
 * Code does.
 */
export const checkCodexAccountRouting = async (
  routing: SubscriptionAccountRouting | undefined,
  deps: CheckCodexAccountDeps,
): Promise<CodexAccountCheck> => {
  if (!routing?.candidates.length) return { kind: 'spawn', unsetEnv: [] };

  const first = routing.candidates[0];
  const identity = await deps.readIdentity().catch(() => null);
  const picked = pickClaudeCodeLogin(routing, identity ? [{ identity }] : []);
  if (picked.kind === 'pinned-missing')
    return notSignedIn(first.name ?? first.externalAccountId, identity);
  return { kind: 'spawn', unsetEnv: CODEX_ROUTED_RUN_UNSET_ENV };
};

/** The login a plain device's Codex uses with the env it inherits. */
export const readDefaultCodexIdentity = (env: Record<string, string | undefined>) =>
  readCodexAccountIdentity({ env });
