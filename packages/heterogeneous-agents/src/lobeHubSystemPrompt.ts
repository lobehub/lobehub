import type { HeteroBrainExecTarget, HeteroHandToolsMode } from '@lobechat/types';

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
 * tool LobeHub mounts. The `builtin-computer-use` builtin needs per-call approval,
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
 * An agent's shell call is a one-shot process: an interactive program (a
 * password or login prompt, a REPL, a TUI) hangs it until the timeout, and a
 * dev server dies with it or leaves nothing to come back to. `lh term` keeps
 * such programs in a background term host where the agent reads the screen,
 * types into them and waits for output, and where a person can take over with
 * `lh term attach` — locally or through `lh device exec -t` from elsewhere.
 * It works the same on macOS, Linux and Windows, so the prompt does not point
 * at tmux, which Windows lacks and which a fresh Mac does not have.
 *
 * In the system prompt rather than the `lh` guide: the agent has to reach for
 * it on its own the moment a command turns interactive.
 */
export const persistentTerminalPrompt =
  'Persistent terminals: each shell command you run is a one-shot process, so anything interactive (a password or login prompt, a y/n question, a REPL, a TUI) or long-running that you need to come back to (a dev server, a watcher) goes into a terminal session of the `lh` CLI instead: `lh term new --name <name> -- <command>` starts one, `lh term read <name>` shows its screen, `lh term send <name> "<text>" --enter` types into it (`--keys C-c,Up,Tab` for keys), and `lh term wait <name> --for <regex>` (or `--exit`, `--idle <ms>`) waits for output instead of polling; `--json` adds the cursor and status. Sessions outlive your shell call and this run, work the same on macOS, Linux and Windows, and need no tmux. When a step needs the person (a password, a 2FA code, a choice only they can make), never ask them to paste a secret into the chat: for a password prompt in a Channel conversation on a connected desktop (`sudo`, `ssh`), prefer a one-time password card with `lh device secret ask --terminal <name> --label "<what>" [--device <deviceId>]` while the prompt is waiting, end your turn saying the card is there, and type the returned `secret://…` handle in your next run with `lh device secret type <handle> --terminal <name> [--device <deviceId>]`; otherwise, or when that is unavailable, give them the session name and the command that takes it over, `lh term attach <name>` on this machine or `lh device exec -t <deviceId> -- lh term attach <name>` from elsewhere (`lh device list` shows this machine\'s id; Ctrl-] detaches), then wait for the program to move on. Never repeat a token or password you read from a session. End sessions with `lh term kill <name>` once the work is done, unless the person wants one kept running. If `lh term --help` fails, this `lh` is too old for it: say so rather than installing tmux.';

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
 * A run the user sent in their own conversation may post a credential card
 * there (`lh vault request`, the `vault:request` capability). Without this the
 * agent asked the person to paste a key or to export it on the machine, or
 * stopped at a login nobody could do. The key never reaches this run: an
 * external agent's environment is fixed when it starts, so the agent is told
 * to end its turn and use the key from its next run.
 *
 * In the system prompt rather than the `lh` guide: the agent must reach for it
 * on its own initiative, the moment a task needs a key it does not have.
 */
export const credentialRequestPrompt =
  'Keys and tokens: when a task needs an API key, token or password you do not have (it is not in your environment), never ask the person to paste it into the chat or to put it in this machine\'s environment or config. Run `lh vault request <ENV_NAME>... --reason "<what you will do with it>"`, naming each value after the environment variable you will read it from (`GITHUB_TOKEN`) and every value the task needs together on one card (`lh vault request S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY`). It posts a card in this conversation where the person saves the key or allows one they saved; you never see the value. This run cannot read it: it is in your environment from your next run in this conversation once they allow it. So end your turn saying the card is there and what you will do once it is allowed.';

/**
 * System prompt for a Brain-Hand run where Claude Code's native local tools are
 * disabled and all file, search, and shell operations proxy through `lobe_cc`
 * MCP tools onto the user's selected execution environment (their connected
 * computer or cloud sandbox).
 */
export const buildHandProxyPrompt = (mode: HeteroHandToolsMode): string => {
  if (mode === 'none') {
    return 'Your built-in local shell and file tools are disabled for this conversation because no execution environment is attached. Answer directly or use the available LobeHub tools (`lobehub_search` / `lobehub_exec`) and `ask_user_question`.';
  }
  const targetDesc =
    mode === 'local-system'
      ? "the user's selected execution device (their computer or cloud machine)"
      : 'a LobeHub cloud sandbox';
  return [
    `Your built-in local tools are disabled; all file, search, and shell operations execute on ${targetDesc} through your \`lobe_cc\` MCP tools (\`read_file\`, \`write_file\`, \`edit_file\`, \`move_files\`, \`glob_files\`, \`grep_content\`, \`search_files\`, \`run_command\`, \`get_command_output\`, \`kill_command\`${mode === 'cloud-sandbox' ? ', `list_files`, `execute_code`, `export_file`' : ''}).`,
    'When the user references a local file or folder with `<localFile path="..." />`, inspect or edit it directly in place using these tools instead of asking the user to upload it. For image files (PNG/JPEG/GIF/WebP), call `read_file` directly — it returns the image visually.',
    'People read your replies in LobeHub from the cloud, so to share a generated image or deliverable file with them, upload it via `run_command` (`lh file upload <path> --json`) or `export_file` (in cloud sandbox) rather than pasting a bare local path.',
  ].join(' ');
};

/** The user's own device an agent process stays on while its commands execute elsewhere. */
export interface BrainHost {
  deviceName?: string;
}

const describeHand = (target: HeteroBrainExecTarget) =>
  [
    target.deviceName ? `device "${target.deviceName}"` : "the user's connected device",
    target.handWorkingDirectory
      ? `working directory \`${target.handWorkingDirectory}\``
      : undefined,
  ]
    .filter(Boolean)
    .join(', ');

/**
 * Opens the instructions of a run whose own device was too busy for it. Unlike
 * a cloud Brain, that device is a real machine of the user's with the same
 * project on it: the agent's built-in shell and file tools would work there
 * and silently put the load back, so it is told why the work moved, not only
 * where. What it takes for granted at home (its worktree, `gh` sign-in, a
 * running dev server) may be missing on the other machine.
 */
const movedWorkPrompt = (target: HeteroBrainExecTarget, { deviceName }: BrainHost): string[] => {
  const brain = deviceName ? `"${deviceName}"` : 'the device you run on';
  const hand = target.deviceName ? `"${target.deviceName}"` : 'the other device';
  return [
    `Two machines are involved in this conversation. You (this process, your sign-in and your session) run on ${brain}, in an empty scratch directory. That machine is overloaded, so LobeHub moved the work to an idle one: the project and every command for it are on ${describeHand(target)}, which is ALREADY pre-selected as the default target for this conversation.`,
    `Do all project work on ${hand}: reading and editing files, git, installs, builds, tests, simulators, browsers, dev servers. Your built-in shell and file tools (Bash, Read, Edit, Write, Grep…) act on ${brain}: use them only to run \`lh\` and for files in your scratch directory, even when you find a copy of the project there. Working there would put back the load this move takes away.`,
    `${hand} is a different computer. Worktrees, uncommitted changes, running processes and sign-ins of ${brain} are not on it, and other runs may share its project folder: before changing code, create your own git worktree there. If the project, a tool or a sign-in (for example \`gh auth status\`) is missing there, or it stops answering, say exactly what is missing and stop; do not fall back to ${brain}.`,
    `Tell the person once, in your first reply, that the commands run on ${hand} because ${brain} is busy.`,
    'Work there with the preinstalled `lh device` CLI (no device ID or `--cwd` needed unless switching):',
  ];
};

/** One machine's load in words, for the runs that share it. */
export interface DeviceLoadFacts {
  cap: number | null;
  deviceName?: string;
  loadPercent: number | null;
  runs: number;
}

/**
 * Tells a run that the machine it shares is loaded, only while it is. An agent
 * cannot see the other runs from inside its own task, and started a full build
 * or another simulator on a machine that already carried a dozen of them.
 */
export const buildDeviceLoadPrompt = ({
  cap,
  deviceName,
  loadPercent,
  runs,
}: DeviceLoadFacts): string =>
  [
    `This machine${deviceName ? ` ("${deviceName}")` : ''} is busy: ${[
      `${runs} other agent run${runs === 1 ? '' : 's'}${cap === null ? '' : ` (it is meant to carry ${cap})`}`,
      loadPercent === null ? undefined : `load average at ${loadPercent}% of its cores`,
    ]
      .filter(Boolean)
      .join(', ')}.`,
    'Keep your own load small: no parallel test suites or builds, no extra simulators, and stop the processes you started once you are done with them. Never stop a process you did not start.',
    'Before a full build, a simulator or a large test suite, run `lh device list`: when an idle device there has the project, run that step on it with `lh device exec <deviceId> --cwd <path> -- <command>`.',
  ].join(' ');

/**
 * System prompt for a Brain-Hand run operating via `lh device exec` and
 * `lh device read|edit|write|cp`: the CLI runs in an isolated empty cloud
 * scratch directory while the user's selected device and working directory are
 * pre-bound as this conversation's default `lh device` target.
 */
export const buildBrainExecPrompt = (
  target: HeteroBrainExecTarget,
  brainHost?: BrainHost,
): string => {
  if (target.mode === 'none') {
    return 'You are running in an isolated cloud workspace with no user device attached. Answer directly or use the available LobeHub tools (`lh`); do not assume any local repository files exist in your current directory.';
  }
  if (target.mode === 'cloud-sandbox') {
    return 'You are running in an isolated cloud workspace. Do not inspect host files outside your current scratch directory; use `lh` tools and report uploaded deliverables with `lh file upload <path> --json`.';
  }
  return [
    ...(brainHost
      ? movedWorkPrompt(target, brainHost)
      : [
          `You are running in an isolated cloud scratch directory (Brain); the user's codebase and files live on ${describeHand(target)}, which is ALREADY pre-selected as the default target for this conversation.`,
          'Do NOT look for the user’s project in your local scratch directory. Perform all remote file and shell operations with the preinstalled `lh device` CLI (no device ID or `--cwd` needed unless switching):',
        ]),
    '`lh device read <path...>` (batch-reads files with line numbers, supports `--offset`/`--limit`; for images it fetches to a local temp path you can inspect directly with your native image reader),',
    '`lh device edit <path> --old <text> --new <text>` (or pipe `{"old":"...","new":"..."}` on stdin for multi-line edits; prints a unified diff),',
    '`lh device write <path>` (writes stdin or `--content`, creates parent dirs),',
    '`lh device cp remote:<path> <local>` / `lh device cp <local> remote:<path>` (binary/file transfer),',
    "and `lh device exec -- <command>` (shell commands, git, grep/rg, builds, tests; for pipelines, redirects, or `&&` compound commands prefer `lh device exec -- sh -c '<command>'`, and add `--no-agent-files` when capturing clean output for parsing).",
    "Minimize round-trips: read related files in one call (`lh device read a b c`) and combine multi-step build/test checks into a single `lh device exec -- sh -c '...'` invocation.",
    "Note: `lh device read|edit|write|cp` operates within the remote device’s served roots (`$HOME` and system temp dir on up-to-date clients; `$HOME` only on older clients); for paths outside served roots, use `lh device exec -- sh -c '...'`.",
    'When the user references `<localFile path="..." />`, inspect or edit it on their device with `lh device read` / `lh device edit` instead of asking them to upload it.',
    'To share a generated file or screenshot in chat, upload it via `lh file upload <path> --json` (or `lh device exec -- lh file upload <path> --json` for a file on their device) and embed the returned `url`.',
  ].join(' ');
};

/**
 * What a run appends to an external agent's own system prompt (`systemPrompt`
 * on the `lh hetero exec` input and on a desktop-local spawn; Claude Code
 * `--append-system-prompt-file`): the identity line, the file-upload rule, the
 * Computer Use rule, the persistent-terminal rule, the credential rule when the
 * run may ask for keys, then the agent's core instruction and speaking
 * style, so the author's own words come last. The system prompt is never shown as words the user said.
 *
 * Undefined for an agent that runs on its own system prompt alone.
 */
export const buildHeterogeneousSystemPrompt = (
  agentType: string | undefined,
  options: {
    /** Brain-Hand `lh device exec` mode: guides native CLI to pre-bound remote Hand. */
    brainExec?: HeteroBrainExecTarget;
    /** The user's own device this run's process stays on, when its work moved to `brainExec`. */
    brainHost?: BrainHost;
    builtinTools?: 'default' | 'none';
    /** The run may post a credential card in its conversation (`vault:request`). */
    credentialRequests?: boolean;
    /** Brain-Hand proxy mode: replaces host-local shell rules with Hand MCP guidance. */
    handTools?: HeteroHandToolsMode;
    /** How the agent talks, already rendered (`speakingStylePrompt`). */
    speakingStyle?: string;
    systemRole?: string | null;
  } = {},
): string | undefined => {
  if (!usesHeterogeneousAgentSystemRole(agentType)) return;
  // The file, Computer Use, terminal and credential rules all go through tools
  // the agent loses with built-in tools off.
  const toolRules =
    options.builtinTools === 'none'
      ? []
      : options.brainExec
        ? [
            buildBrainExecPrompt(options.brainExec, options.brainHost),
            ...(options.credentialRequests ? [credentialRequestPrompt] : []),
          ]
        : options.handTools
          ? [buildHandProxyPrompt(options.handTools)]
          : [
              remoteViewerFilePrompt,
              computerUsePrompt,
              persistentTerminalPrompt,
              ...(options.credentialRequests ? [credentialRequestPrompt] : []),
            ];
  return [
    lobeHubIdentityPrompt,
    ...toolRules,
    options.systemRole?.trim(),
    options.speakingStyle?.trim(),
  ]
    .filter(Boolean)
    .join('\n\n');
};
