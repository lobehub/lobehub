import { usesHeterogeneousAgentSystemRole } from '../config';

/**
 * The one line every run tells an external agent about where it runs. Nothing
 * else rides along by default: behavior rules belong to the runs that need them.
 */
export const lobeHubIdentityPrompt =
  'You are running inside LobeHub as an external agent: the user is talking to you in a LobeHub conversation, which shows your replies.';

/**
 * A share visitor talks to the creator's agent from their own browser while it
 * runs on the creator's machine, so a report the agent writes to a file never
 * reaches them unless it is registered as a Work, which uploads it and shows it
 * as a card under the reply.
 *
 * It goes in the system prompt rather than the `lh` guide (`lobeHubCliGuide`):
 * as a Claude Code skill only the guide's description stays in context, and it
 * fires when the request is about LobeHub. Writing a report or deploying a site
 * is not, so a rule the agent must follow on its own initiative never got read.
 */
export const shareVisitorWorkPrompt =
  'This conversation is with a visitor of a shared agent, who cannot open files on this machine. When you finish something they will open afterwards — a report or other document you wrote to a file, a generated file, a deployed site or a published link — register it with the preinstalled `lh` CLI so it shows as a card under your reply: `lh work create --file <path>` for a file (the title defaults to the file name) or `lh work create --url <url> --title <title>` for a link. Register each deliverable once it is final; registering the same file or link again adds a version. Skip scratch and intermediate files, and GitHub or Linear pull requests and issues, which register themselves. `lh man work create` lists the other flags.';

/**
 * What a run appends to an external agent's own system prompt (`systemPrompt`
 * on the `lh hetero exec` input and on a desktop-local spawn; Claude Code
 * `--append-system-prompt-file`): the identity line, the Work rule for a share
 * visitor's run, then the agent's core instruction, so the author's own words
 * come last. The system prompt is never shown as words the user said.
 *
 * Undefined for an agent that runs on its own system prompt alone.
 */
export const buildHeterogeneousSystemPrompt = (
  agentType: string | undefined,
  options: { shareVisitor?: boolean; systemRole?: string | null } = {},
): string | undefined => {
  if (!usesHeterogeneousAgentSystemRole(agentType)) return;
  return [
    lobeHubIdentityPrompt,
    options.shareVisitor ? shareVisitorWorkPrompt : undefined,
    options.systemRole?.trim(),
  ]
    .filter(Boolean)
    .join('\n\n');
};
