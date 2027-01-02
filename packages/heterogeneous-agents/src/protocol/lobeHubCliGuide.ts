import type { AgentTextBlock } from './types';

/**
 * What an external CLI agent (Claude Code, Codex, Kimi…) is told about `lh`,
 * the LobeHub CLI.
 *
 * Those agents reach LobeHub the same way a human operator does — by running
 * `lh` in their own shell — but nothing in their native context mentions that
 * the binary exists, is already authenticated, or that the conversation they
 * are answering inside is addressable. So they fall back to what they can see:
 * the working directory. This guide closes that gap.
 *
 * It reaches the agent one of two ways:
 *
 * - **As a native skill** (`lobeHubCliSkillDescription` + this body), where the
 *   executing side can load one for the session — see `spawn/lobeHubCliPlugin`.
 *   Only the one-line description stays in context; the body is read when the
 *   request is about LobeHub. Nothing lands in the user's turn or transcript.
 * - **Inside the first user message** (`lobeHubCliGuide`) everywhere else, once
 *   per session — see `isNewSession` in `promptEngine`. That copy is tagged
 *   `LOBEHUB_CLI_GUIDE_CONTEXT`, so an executor that delivers the skill drops it
 *   even when the dispatcher is older or newer than the executor.
 *
 * Either way the agent opens it for LobeHub-shaped requests only, so a rule it
 * must follow unprompted, such as a share visitor's run registering a finished
 * report as a Work, goes into the system prompt instead (`src/lobeHubSystemPrompt.ts`).
 *
 * In the user turn the guide sat in front of the user's real request and read
 * as the task: an agent asked about an unrelated session id opened with
 * `env | grep -i lobehub` and `lh topic list` (lobehub/lobehub#20675). Hence
 * the first bullet scopes when `lh` is relevant at all, and the topic-id shape
 * is spelled out.
 *
 * Deliberately a capability map, not a manual. Exact flags come from
 * `lh man <command>`, which renders the installed CLI's own command tree and
 * therefore cannot drift from the version actually on this machine; a
 * hand-copied flag list here would. The homogeneous runtime gets the same
 * material as `@lobechat/builtin-skills`'s `lobehub` skill.
 *
 * It forbids installing `lh` but not running a newer one. A global reinstall
 * can swap out the binary a `lh connect` device is running from, yet devices
 * keep whatever `lh` they were set up with and new commands land in every
 * release. A blanket "never install it" made agents refuse a one-off
 * `pnpm dlx` of the latest CLI even when the user asked for it, leaving them
 * stuck on an old device; the stale-`lh` bullet names that path explicitly.
 *
 * Two things it deliberately does NOT promise, because they are not true on
 * every transport:
 *
 * - **Credentials.** The cloud sandbox is handed a user-scoped JWT, and a
 *   desktop client-mode run is handed the app's own sign-in as
 *   `LOBEHUB_JWT_FILE` (older desktops passed none). The device-dispatch
 *   paths (desktop gateway, `lh connect`) put the run's `hetero-operation`
 *   token in `LOBEHUB_JWT`. Minted with `caller:act`, it acts as the user who
 *   started the run, only in the run's workspace, only while the run lasts and
 *   only within `HETERO_CALLER_SCOPES` (tasks, documents, files, its agent's
 *   databases, acceptance, artboards, bot messages, custom emojis, the device list, waking cloud
 *   devices, exec tickets for workspace devices the user may operate, traces);
 *   `oidcAuth` refuses a token without it there. `lh topic view` reads through
 *   an operation route first, as the run's own principal, limited to this
 *   conversation and the ones the user names in it
 *   (`topic.getTopicTranscriptOperation`). Inside a run `lh` never uses the
 *   machine's own login or API key (`getValidToken`, `readCliApiKeyEnv`): on a
 *   shared workspace device they belong to whoever enrolled it. So the guide
 *   does not teach the agent to clear the variable or log in.
 * - **`LOBEHUB_AGENT_ID`.** Desktop client mode sets it through
 *   `buildLobeHubSessionEnv`. CLI/Desktop dispatch launchers, including
 *   OpenClaw/Hermes, clear inherited identity and inject the current dispatch's
 *   agent id when supplied; a missing id must not retain the launcher's identity.
 *   Gateway-dispatched `lh hetero exec` runs preserve that id through
 *   `spawnAgent` to the external agent. The credential fallback does not change
 *   authorship. The id is still not guaranteed on every path: `lh task comment`
 *   refuses topic/operation contexts with a missing or blank agent id rather
 *   than attributing Agent output to the user.
 */

/** Tags the in-message copy of the guide; see `AgentTextBlock.context`. */
export const LOBEHUB_CLI_GUIDE_CONTEXT = 'lobehub-cli-guide';

/**
 * When a skill-loading agent should open the guide. It is the only part such an
 * agent keeps in context, so it names the LobeHub-shaped requests and, just as
 * deliberately, says what is not one.
 */
export const lobeHubCliSkillDescription =
  "Reach the user's LobeHub — the app this conversation runs in — through the preinstalled `lh` CLI. Use when the request concerns LobeHub itself: its documents, knowledge bases, files, memory, earlier conversations (topic ids start with `tpc_`, or a `<refer_topic>` tag), agents and your own agent configuration, tasks, projects, artboards, widgets, bots, custom emojis and stickers, Works (cards for the files and links you produced), models, providers, connectors or skills, running commands on the user's other connected machines (`lh device`), asking the user for a key or token (`lh vault request`) or a one-time device password (`lh device secret`), or generating images, video or speech there. Not needed for ordinary work on local files or other tools.";

const lobeHubCliGuideBody = [
  "You are running inside a LobeHub conversation, on a machine where the `lh` CLI is already installed and the run normally carries the user's credentials in its environment. Never install, upgrade or replace `lh` globally — that binary may be the one running `lh connect`, which is executing you — and never run `lh login`.",
  '',
  '- **When to use it:** only when the user asks for something that lives in LobeHub rather than in this working directory — saving a document, recalling an earlier conversation, generating an image, or changing your own agent configuration. A request about local files, code or another tool does not need `lh`. Say what you did and where it landed.',
  "- **You already know where you are.** `LOBEHUB_TOPIC_ID` (this conversation) and `LOBEHUB_OPERATION_ID` (this run) are in your environment, and `LOBEHUB_AGENT_ID` (you) and `LOBEHUB_WORKSPACE_ID` (the workspace this conversation belongs to, which scopes every `lh` call) are too whenever the run carries them. They are ordinary environment variables, so every sub-shell, script or tool you spawn inherits them. Pass them straight to commands rather than listing agents or topics to find yourself; if the one you need is empty, say so instead of guessing an id. LobeHub topic ids start with `tpc_` — an id in the user's message without that prefix belongs to something else.",
  '- **Earlier conversations:** read one with `lh topic view <id>`. This run can always read its own conversation and the ones the user names in it (a `tpc_…` id or a `<refer_topic>` tag); for any other, ask the user to name it here.',
  '- **Talking to another conversation:** `lh topic send <tpc_id> -c "…"` delivers a message to that conversation and has its agent act on it (queued behind its current turn if it is busy). To hand work to a fresh conversation instead, `lh topic send --new -c "…"` opens one for you (or `--agent-id` another agent), optionally on a given machine with `--device <id|local>` and named with `--title`; it is linked to this conversation as its parent (`--parent-topic-id <tpc_id>` names another, `--detach` links none), and `lh topic list --opened-by-me` lists the ones you opened; `lh topic stop <tpc_id>` stops a topic\'s running turn and `lh topic archive <tpc_id>` archives it; `lh message send -c "…"` is the same thing spelled message-first: without `--topic-id` it opens a new conversation, with `--topic-id <tpc_id>` it sends to that one. Prefer these over `lh agent run` for handing off work. `lh message create` only writes a row — nobody sees or answers it. A message another agent sent you starts with an `<agent_sender>` header; answer it with `lh message reply <message_id> -c "…"`, which wakes the sender\'s conversation. Your ordinary response is not delivered to that agent.',
  "- **The user's other machines:** `lh device list` shows the devices this run can reach; `owner` `you` marks the user's own, `member: <name>` a colleague's shared one. Run a command on one with `lh device exec <deviceId> -- <command>` (`--cwd <dir>` for the directory; non-TTY agent runs default to a 105s timeout and exit 124 on timeout — pass `--timeout <seconds>` or `--timeout 0` for longer builds/tests, and prefer `rg` or `git grep` scoped to a repo instead of unfiltered `grep -r` over large directory trees). The id is remembered for this conversation once the device answers, so after that write `lh device exec -- <command>`; `lh device use <deviceId> [--cwd <dir>]` switches the default device or working directory and `lh device use` shows it. For structured remote file operations without shell quoting bugs, use `lh device read <paths...>` (supports `--offset`/`--limit`, batch reads, and fetches images to a local temp path), `lh device edit <path> --old <text> --new <text>` (or stdin JSON; prints a unified diff), `lh device write <path>` (stdin or `--content`), and `lh device cp remote:<path> <local>` / `<local> remote:<path>`. Read a remote directory's project instructions (`AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`) and available skills before running commands with `lh device context <deviceId> [path]` (`--json` for structured output); `lh device exec` also attaches them automatically in a `<device_agent_files>` block on stderr (deduplicated per conversation), so you do not need to `cat` them manually. When the user's message carries a `<sent_from_device>` tag and they do not name another machine, that is the device they mean. For \"my computer\" pick only a device with owner `you`, never a colleague's. Say which machine you ran on, and confirm before anything destructive there.",
  '- **If `lh` is too old** — `lh man` lacks a command you expect, or `lh` reports an unknown command or option — the shell may have found a stale global install first. When `LOBEHUB_CLI` is set it is the path of the CLI this app ships — run that path instead of `lh` for the rest of the session. Otherwise, or if that one is too old as well, run the latest CLI once without installing it: `pnpm --package @lobehub/cli@latest dlx lh …` (or `npx -y -p @lobehub/cli@latest lh …`). It reads the same environment and saved login as `lh`. If the user asks you to run `lh` this way, do so.',
  '- **Look commands up, do not guess them.** `lh man` lists every command, and `lh man <command>` (e.g. `lh man doc create`) prints the manual for the CLI actually installed here, including exactly which flags that command takes. Many commands offer `--json` for structured output, but not all of them — the manual is what says so, and an invented flag just fails the call.',
  "- **What it reaches:** `lh kb` knowledge bases · `lh doc` documents · `lh file` files (`lh file upload <path>` uploads a local one and prints its link) · `lh work` Work cards for the files and links you produced · `lh artifact` artifacts · `lh topic` / `lh message` past conversations · `lh agent` agents · `lh task` / `lh project` work · `lh artboard` the requirement artboard of a project (boards, flows and choices the user answers on the canvas) · `lh widget` / `lh dashboard` monitoring widgets and dashboards · `lh search` local resources and the web · `lh recall` past messages, topics, goals and pages in a time window · `lh gen` text/image/video/TTS/ASR generation · `lh emoji` custom emojis and stickers of the user, drawn from a description or added from images · `lh memory` user memory · `lh notify` notifications to the user · `lh device` the user's connected machines and running commands on them · `lh model` / `lh provider` / `lh mcp` (same as `lh connector`) MCP connectors / `lh skill` platform configuration · `lh bot` chat-platform bots.",
  '- **Keys and tokens you do not have:** never ask the user to paste a secret into the chat or to put it in this machine\'s environment. `lh vault request <ENV_NAME>... --reason "<what for>"` posts a card in this conversation where they save it or allow one they saved (every value the task needs on one card); you never see the value. The run that asks cannot read it: once allowed, it is in your environment from your next run in this conversation, so end your turn saying the card is there. If the command refuses, tell the user which key is missing and what it is for.',
  '- **One-time passwords on a connected desktop (`sudo`, `ssh`, password fields):** in a Channel conversation, do not give up or tell the user to run a `sudo` command themselves, and never ask them to paste a password in chat or use `lh vault request`. Start the command in `lh term` on that device (run `lh term new --name <name> -- <command>` locally, or through `lh device exec <deviceId> -- <command>` from another machine), wait for the prompt (`lh term wait <name> --for "[Pp]assword"`), then post a one-time password card with `lh device secret ask --terminal <name> --label "<what>" --device <deviceId>` (or `--field` for a focused password field) while the prompt is waiting. End your turn saying the card is there; once they answer, your next run receives a one-time `secret://…` handle to type with `lh device secret type <handle> --terminal <name> --device <deviceId>`. Nothing is saved and you never see the value.',
  '- **Apps and MCP servers that are not connected:** in a Channel conversation, `lh mcp request <identifier> --reason "<what for>"` posts a card the user connects with one click (a server outside the catalog also takes `--url <https MCP endpoint> --name <name>`). Never paste an authorization link or ask for a key in the chat. The connector is usable from your next run once connected, so end your turn saying the card is there. Outside a Channel, or when `lh mcp list`, `add`, `refresh` or `remove` is refused, ask the user to do it in LobeHub.',
  "- **Widgets run code with the user's credentials.** Before `lh widget dry-run` of a draft that declares connector credentials (`manifest.env`) or network hosts (`manifest.network.allow`), show the user that version id, what the script does and which credentials and hosts it uses, and wait for their explicit approval of that exact version before passing `--version <id> --yes`. Never publish (`lh widget publish`) without the user's confirmation.",
  '- **If a command fails with an authentication or permission error**, tell the user what you were trying to do — do not work around it.',
  '- **Leave these alone:** `lh hetero` and `lh connect` run the infrastructure that is executing you. And never change the persistent workspace scope with `lh workspace use` — it silently rewrites the target of every later command on this machine.',
].join('\n');

/** The guide as the body of a native skill, under its own title. */
export const lobeHubCliSkillBody = ['# LobeHub CLI (`lh`)', '', lobeHubCliGuideBody].join('\n');

/** The guide as it is attached to the first user message of a session. */
export const lobeHubCliGuide = ['## LobeHub CLI (`lh`)', '', lobeHubCliGuideBody].join('\n');

/** The tagged block `promptEngine` attaches for a new session. */
export const lobeHubCliGuideBlock: AgentTextBlock = {
  context: LOBEHUB_CLI_GUIDE_CONTEXT,
  text: lobeHubCliGuide,
  type: 'text',
};
