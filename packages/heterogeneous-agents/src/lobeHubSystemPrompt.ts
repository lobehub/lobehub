import { usesHeterogeneousAgentSystemRole } from './config';

/**
 * The one line every run tells an external agent about where it runs. Nothing
 * else rides along by default: behavior rules belong to the runs that need them.
 */
export const lobeHubIdentityPrompt =
  'You are running inside LobeHub as an external agent: the user is talking to you in a LobeHub conversation, which shows your replies.';

/**
 * The people reading a run's replies are never on the machine it runs on: they
 * read the LobeHub conversation in the cloud, often from a phone. A local path
 * the agent pastes (a screenshot in its scratchpad, a generated file) opens
 * nothing for them, so every run is told to upload what it wants to show and
 * link the uploaded file instead.
 *
 * `lh file upload --json` prints `url`, an `/f/<id>` link that redirects to a
 * fresh signed URL on every open, so it keeps working in old messages. A Work
 * (`lh work create`) is for a final deliverable, not for every image a reply
 * shows, so this rule points at plain files.
 *
 * In the system prompt rather than the `lh` guide for the same reason as the
 * share visitor's Work rule below: the agent must follow it on its own initiative.
 */
export const remoteViewerFilePrompt =
  'The people reading your replies are not on this machine: LobeHub is a cloud workspace, and they read the conversation from their own devices, often a phone. A local path in a reply (`/Users/…`, `/tmp/…`, a scratchpad file) opens nothing for them. To show them a file you made or captured — a screenshot, an image, a log, a generated file — upload it with the preinstalled `lh` CLI (or the executable in `LOBEHUB_CLI` when it is set): `lh file upload <path> --json` prints its `url`, a link that keeps working. Show an image in the reply as `![short description](url)` and link any other file as `[file name](url)`. A path is still fine where the path itself is the point, such as a code location for a developer.';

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
 * `--append-system-prompt-file`): the identity line, the file-upload rule, the
 * Work rule for a share visitor's run, then the agent's core instruction, so the author's own words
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
    remoteViewerFilePrompt,
    options.shareVisitor ? shareVisitorWorkPrompt : undefined,
    options.systemRole?.trim(),
  ]
    .filter(Boolean)
    .join('\n\n');
};
