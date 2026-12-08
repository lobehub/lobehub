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
 * share visitor rule below: the agent must follow it on its own initiative.
 */
export const remoteViewerFilePrompt =
  'The people reading your replies are not on this machine: LobeHub is a cloud workspace, and they read the conversation from their own devices, often a phone. A local path in a reply (`/Users/…`, `/tmp/…`, a scratchpad file) opens nothing for them. To show them a file you made or captured — a screenshot, an image, a log, a generated file — upload it with the preinstalled `lh` CLI (or the executable in `LOBEHUB_CLI` when it is set): `lh file upload <path> --json` prints its `url`, a link that keeps working. Show an image in the reply as `![short description](url)` and link any other file as `[file name](url)`. A path is still fine where the path itself is the point, such as a code location for a developer.';

/**
 * Computer Use for an external agent is a CLI in its own shell (AUV), not a
 * tool LobeHub mounts. The `lobe-computer-use` builtin needs per-call approval,
 * which the `lobehub_search` / `lobehub_exec` bridge cannot show, so it is not
 * offered there; and Claude Code's own instructions say computer use comes from
 * `mcp__computer-use__*` tools, so without this rule it concluded it had none
 * and stopped at screens it could have operated.
 *
 * The desktop app names the binary it ships in `LOBEHUB_COMPUTER_USE`
 * (`withEmbeddedCliEnv`); otherwise a user-installed `auv` on PATH is used. A
 * machine with neither (a cloud sandbox) has no Computer Use, which the agent
 * is told to say. Calls run without a confirmation card, matching how the
 * agent's shell already runs.
 *
 * The implementation's name means nothing to the people reading the replies,
 * so the prompt calls it only "Computer Use" and tells the agent never to name
 * the binary, its commands or the variable to them.
 *
 * In the system prompt rather than a skill: the agent must reach for it on its
 * own initiative, mid-task, not only when the request names it.
 */
export const computerUsePrompt =
  "Computer Use: you can see and operate this computer's screen — take screenshots, click, type and press keys in any desktop app or browser window — by running the Computer Use executable in your shell: the path in `LOBEHUB_COMPUTER_USE` when it is set, otherwise `auv` if it is on PATH. This is how computer use works in a LobeHub conversation: there are no `mcp__computer-use__*` tools here, and their absence does not mean you cannot use the computer. Use it when a task needs an app's on-screen interface that your shell, file and web tools cannot reach (a sign-in in the user's browser, a desktop app's settings, checking what is on screen); use those tools for everything else. Look commands up instead of guessing flags: `<executable> invoke --help` lists them and `<executable> invoke <command> --help` gives exact options; `<executable> doctor` reports missing permissions, which you then name to the user. A capture (`display.capture`, `window.capture`, `screen.captureRegion`) prints the path of a local image: open that file to look at the screen, and never describe the screen from the capture's metadata alone. Clicks, typing and key presses are real input on the user's machine and run without a confirmation prompt, so stay within the task and check the effect of each important action with a fresh capture. Never use it to get past a CAPTCHA or other human-verification check; hand that step to the user. If neither executable exists, this machine has no Computer Use: say so instead of installing it. When you talk to the user, call it Computer Use or just say what you did on screen (took a screenshot, clicked the button); never name the executable, its commands, its run IDs or this environment variable to them.";

/**
 * A share visitor talks to the creator's agent from their own browser while it
 * runs on the creator's machine. Nothing else in the run says so: the CLI's own
 * user-level instructions (`~/.claude/CLAUDE.md`) and the earlier turns describe
 * the creator, so without this the agent addresses the visitor as the creator
 * and answers with paths on the creator's machine. A report the agent writes to
 * a file never reaches the visitor unless it is registered as a Work, which
 * uploads it and shows it as a card under the reply.
 *
 * It opens every visitor turn (`systemContext`), not the system prompt: the
 * system prompt reaches only Claude Code, and only through an `lh` new enough to
 * forward it, while the turn's context reaches every agent type through every
 * `lh` version. Repeating it each turn also keeps it ahead of the earlier turns,
 * which may have been answered without it. Not in the `lh` guide
 * (`lobeHubCliGuide`) either: as a Claude Code skill only the guide's
 * description stays in context, and writing a report is not a LobeHub request.
 */
export const shareVisitorContextPrompt =
  'The person writing to you is a visitor of a shared agent, not the owner of this machine. Instructions you have about the user (how to address them, their preferences, their files) describe the owner, not this visitor. The visitor cannot open files on this machine, so never answer with a local path. When you finish something they will open afterwards — a report or other document you wrote to a file, a generated file, a deployed site or a published link — register it with the preinstalled `lh` CLI so it shows as a card under your reply: `lh work create --file <path>` for a file (the title defaults to the file name) or `lh work create --url <url> --title <title>` for a link. Register each deliverable once it is final; registering the same file or link again adds a version. Skip scratch and intermediate files, and GitHub or Linear pull requests and issues, which register themselves. `lh man work create` lists the other flags.';

/**
 * What a run appends to an external agent's own system prompt (`systemPrompt`
 * on the `lh hetero exec` input and on a desktop-local spawn; Claude Code
 * `--append-system-prompt-file`): the identity line, the file-upload rule, the
 * Computer Use rule, then the agent's core instruction, so the author's own
 * words come last. The system prompt is never shown as words the user said.
 *
 * Undefined for an agent that runs on its own system prompt alone.
 */
export const buildHeterogeneousSystemPrompt = (
  agentType: string | undefined,
  options: { systemRole?: string | null } = {},
): string | undefined => {
  if (!usesHeterogeneousAgentSystemRole(agentType)) return;
  return [
    lobeHubIdentityPrompt,
    remoteViewerFilePrompt,
    computerUsePrompt,
    options.systemRole?.trim(),
  ]
    .filter(Boolean)
    .join('\n\n');
};
