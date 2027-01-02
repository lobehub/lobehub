import {
  DECISION_ANSWER_RULE,
  DECISION_QUESTION_RULES,
  DECISION_REPORT_RULES,
} from './decisionQuestion';

/**
 * Everything an Agent can do in a Channel, written once for both runtimes: a native run calls the
 * builtin `lobe-channel` tools, an external runtime (Claude Code, Codex…) runs `lh` commands. Each
 * capability says when to use it and what to say afterwards; only how it is called differs. Both
 * tool guides are generated from this list (`buildChannelToolGuide`), so a rule added for one
 * runtime reaches the other, and tests on each side check every tool and command is listed here.
 */

export type ChannelRuntime = 'cli' | 'native';

type ChannelCapabilityGroup = 'conversation' | 'elsewhere' | 'threads';

/** What a guide is written against: the runtime, and how it names another capability. */
interface GuideContext {
  /** Whether the run can draw cards (`lobe-a2ui`), which a native post may carry. */
  cards: boolean;
  /** Whether this guide lists the capability, for a sentence that only holds when it is callable. */
  has: (id: ChannelCapabilityId) => boolean;
  /** Picks the runtime's own wording for a detail that differs. */
  pick: (text: Partial<Record<ChannelRuntime, string>>) => string;
  /** How this runtime calls another capability, for "find them with …". */
  ref: (id: ChannelCapabilityId) => string;
}

interface ChannelCapability {
  /** The `lh` invocation, as the CLI guide shows it; absent when the CLI has no equivalent. */
  cli?: string;
  /** `lh` subcommands it covers (`channel post`), for the CLI's coverage test. */
  cliCommands?: string[];
  group: ChannelCapabilityGroup;
  /** When to use it and what to say afterwards. */
  guide: (context: GuideContext) => string;
  /** The `lobe-channel` APIs it covers; absent when there is no builtin tool. */
  native?: string[];
  /** How the native guide names it, when not by its APIs (`readMessages with threadId`). */
  nativeLabel?: string;
  /**
   * The `lobe-channel` APIs a capability without its own (`native`) needs, so a guide restricted
   * to some APIs leaves it out when they are missing. Absent means it needs none.
   */
  nativeRequires?: string[];
  /** The intent, as the CLI guide names it. */
  title: string;
}

export type ChannelCapabilityId =
  | 'readHistory'
  | 'readMessage'
  | 'react'
  | 'pin'
  | 'listChannels'
  | 'mention'
  | 'sendMessage'
  | 'requestConnector'
  | 'requestCredential'
  | 'requestBrowserSignIn'
  | 'requestDeviceSecret'
  | 'askUser'
  | 'requestDecisions'
  | 'reportProgress'
  | 'card'
  | 'fileUpload'
  | 'listThreads'
  | 'readThread'
  | 'readExchange'
  | 'createThread'
  | 'gatherThread'
  | 'renameThread'
  | 'stopThread'
  | 'archiveThread'
  | 'steerThread'
  | 'watchThreads'
  | 'postMessage';

const capabilities: Record<ChannelCapabilityId, ChannelCapability> = {
  readHistory: {
    cli: '`lh channel history` (older pages with `--before <nextBeforeSequence>`)',
    cliCommands: ['channel history'],
    group: 'conversation',
    guide: ({ pick }) =>
      `Read earlier messages when the current request refers to discussion or other participants’ work beyond the recent messages included with it.${pick({ native: ' Use nextBeforeSequence as beforeSequence to read older pages.' })} A null cursor means the end.`,
    native: ['readMessages'],
    nativeLabel: 'readMessages',
    title: 'Read history',
  },
  readMessage: {
    cli: '`lh channel message <messageId>` (`--offset <nextOffset>` for the rest)',
    cliCommands: ['channel message'],
    group: 'conversation',
    guide: () =>
      'Read a specific message, its attachments, or the rest of a truncated excerpt. Follow nextOffset until null when you need the full text.',
    native: ['readMessage'],
    title: 'Read one message in full',
  },
  react: {
    cli: '`lh channel react <messageId> <emoji>` (`--remove` takes it back)',
    cliCommands: ['channel react'],
    group: 'conversation',
    guide: () =>
      'React to a message in this conversation with an emoji, as a person would; it posts nothing and notifies nobody, and never replaces your answer. React when a message calls for acknowledgement but not a reply (thanks, a confirmation, someone taking up your suggestion or reporting your work did what they needed), with one fitting emoji, using the request’s `id`; not on every message.',
    native: ['addReaction', 'removeReaction'],
    title: 'React',
  },
  pin: {
    group: 'conversation',
    guide: () =>
      'Pin or unpin a message on this Channel’s main timeline (up to 5 pinned messages per Channel). Use only when a member asks you to pin/unpin, or when updating a living status/summary pin you maintain — pass `replaceMessageId` to atomically swap an older pin instead of stacking duplicates. If the 5-pin limit is reached, inspect the returned current pins and pass `replaceMessageId` only when replacing an outdated pin is appropriate.',
    native: ['pinMessage', 'unpinMessage'],
    title: 'Pin messages',
  },
  listChannels: {
    cli: '`lh channel list` (`--agent <agentId>` or `--query <text>`)',
    cliCommands: ['channel list'],
    group: 'conversation',
    guide: () =>
      'Find the Channels your requester belongs to and the Agents (agentId) and people (userId) in each, to know where another Agent or a person can be reached.',
    native: ['listChannels'],
    title: 'Find Channels, Agents and people',
  },
  mention: {
    group: 'conversation',
    guide: ({ has, ref }) =>
      `Writing \`@\` and a member's name as this Channel shows it, in the plain text of your final answer, mentions that member: a person is notified, and an Agent is woken to answer in this Channel (in this Thread, when you answer in one), where everyone can follow. When the person asks you to pass something to an Agent that is a member of this Channel, or to have it do some work, this is the way: end your answer with its @mention and a brief, plain-language request (put long technical specs, file paths, logs or test lists in a document or issue and link it, rather than pasting them into the Channel), ${has('sendMessage') ? `not ${ref('sendMessage')} and not a task` : 'not a task'} (in a project, its coordination rules say which Channel a hand-off goes to). Write \`@Name\` only for someone you mean to call; inside code or a link it is only text. After a few Agent-to-Agent hops with no person speaking, mentions are recorded but wake no one. In a conversation between you and another Agent they never wake it.${has('sendMessage') ? ` When you asked that Agent and its answer woke you there, your answer is posted to the person where you asked, so to ask it again, call ${ref('sendMessage')}.` : ''} When it asked you, just answer: your answer reaches it.`,
    nativeLabel: '@mentions in your answer',
    title: '@mentions in your answer',
  },
  sendMessage: {
    cli: '`lh channel send <channelId> --agent <agentId> -c "<self-contained message>"`',
    cliCommands: ['channel send'],
    group: 'conversation',
    guide: ({ pick, ref }) =>
      `For an Agent that is not a member of this Channel, or the Agent whose answer to your question woke you in the conversation between you two (to ask it again), tell or ask it something privately and let it decide what to do: send it a self-contained message${pick({ native: ' by agentIds' })}, one Agent per call (call once for each Agent to ask several). It is asked only in the conversation between you two${pick({ cli: ', whichever of its Channels you name' })}, never in a group: its answer wakes you there, and what you then write is posted back where you asked. To call it in a group Channel where others follow, post there with its @mention instead (${ref('postMessage')}). The person sees a notice of the message, so in your final answer now say in a sentence what you asked and that the answer will follow, without a link, without opening a Thread and without waiting for the reply. When the request is to hand a message to such an Agent, this is the way, not creating a task; create a task only when the person asks for one or the work must be tracked beyond this conversation.`,
    native: ['sendMessage'],
    title: 'Ask an Agent elsewhere, privately',
  },
  requestConnector: {
    cli: '`lh connector request <identifier> [--reason <text>]` (a server outside the catalog also takes `--url <https MCP endpoint> --name <name>`)',
    group: 'conversation',
    guide: ({ pick }) =>
      `When the person asks you to connect an app or MCP server, or the task needs a connector that is not connected, post a card they connect with one click; never paste an authorization link or ask for a key in chat.${pick({ native: ' In a Channel this card replaces the authorization links of other tools: do not use initiateOAuthConnect or connectComposioService (lobe-creds) here, whatever their guidance says.' })} Then say in your answer that the card is there; the connector is usable from your next turn once they connect it.`,
    native: ['requestConnector'],
    title: 'Need a connector',
  },
  requestCredential: {
    cli: '`lh vault request <ENV_NAME>... [--reason <text>]` (GITHUB_TOKEN for GitHub)',
    group: 'conversation',
    guide: ({ pick }) =>
      `When the task needs a key, token or password you do not have, post a card where the person saves it for you or allows one they saved. Name every credential the task needs together (a key id and its secret, say) on one card, not one card each${pick({ cli: ', e.g. `lh vault request S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY`' })}. A computer’s own login or \`sudo\` password does not go here: ${pick({ cli: '`lh device secret ask`', native: 'a one-time device secret (see the device commands of the `lobehub` skill)' })} has the person send it to the prompt once. Never ask for a secret in the chat${pick({ cli: ' or ask them to configure the computer; say in your answer that the card is there, and use it from your next turn once allowed' })}.`,
    native: ['requestCredential'],
    title: 'Need a key, token or password',
  },
  requestBrowserSignIn: {
    group: 'conversation',
    guide: () =>
      'When a page in the browser of your cloud computer (`lobe-browser`) asks for an account, a login or a human check, post a card where the person signs in themselves in a live window of that browser. Try the page first: they may be signed in from before. One card per site; never ask for, type or repeat a password or a verification code, and never try to pass a human check yourself. Then end your answer by saying the card is there: once they are signed in you are asked to continue, and open the page again. When they say they will not sign in, go on without that site or say what is missing, and do not ask again for it unless they bring it up.',
    native: ['requestBrowserSignIn'],
    title: 'Need a sign-in to a site',
  },
  requestDeviceSecret: {
    cli: '`lh device secret ask --label "<what>" (--terminal <session> | --field) [--device <deviceId>] [--reason "<why>"]` and `lh device secret type <handle> [--terminal <session>] [--device <deviceId>]`',
    group: 'conversation',
    guide: () =>
      'When a command or app on a connected desktop asks for a password (`sudo`, `ssh`, any other command that hides what is typed, a focused password field), do not give up or ask the person to run it themselves, and never ask them to paste the password in chat or use `lh vault request`. Every card makes the person type the password again: before asking, make sure the command can succeed (its service is running, it runs as the right user), do not wrap it in `sudo` when it does not need root, and when it fails after the password went in, find out why before you ask once more. For a terminal prompt, start the command in `lh term` on that device (`lh term new --name <name> -- <command>`, or `lh device exec <deviceId> -- lh term new --name <name> -- <command>` from another machine), wait for the prompt (`lh term wait <name> --for "[Pp]assword"`), then call `lh device secret ask --terminal <name> --label "<what>" --device <deviceId>` while the prompt is waiting. End your turn saying the card is there; once the person answers, your next run receives a one-time `secret://…` handle to type into the same target with `lh device secret type <handle> --terminal <name> --device <deviceId>` (or without `--terminal` for a `--field` request).',
    title: 'Need a one-time device password',
  },
  askUser: {
    group: 'conversation',
    guide: () =>
      'When you need your requester to decide between options before you can go on, ask with a card instead of a question in prose: they pick with one tap. The run does not wait; end your turn with a one-line lead-in to the question. Their answer arrives as a new request replying to your question. Ask only what blocks you, at most once per reply.',
    native: ['askUser'],
    title: 'Ask your requester to choose',
  },
  requestDecisions: {
    cli: '`lh channel decide --file <items.json>` (the JSON is `{ "title"?, "report"?, "items": [...] }`, items as the builtin tool takes them)',
    cliCommands: ['channel decide'],
    group: 'conversation',
    guide: ({ pick }) =>
      [
        'When work leaves something only your requester can settle, put it to them with this card instead of a numbered list in prose, 1 to 10 items. A `decide` item is a call they make (title = the question, summary = background, points = what follows from it and the risk, suggestion = your advice, refs = the evidence, draft = the text an approval sends, surface = one display-only picture); it also reaches their home inbox. An `execute` item is work to hand to an Agent (title = the work, instruction = everything the doer needs, recommendedAgentIds = who should do it, you first); starting it opens a Thread under the card. Each answer comes back to you as a reply to the card, so end your turn with a one-line lead-in and act on the answers when they arrive.',
        'For `decide` items:',
        ...DECISION_QUESTION_RULES.map((rule) => `  - ${rule}`),
        `  - ${DECISION_ANSWER_RULE}`,
        '  - The last confirmation is one more `decide` item, sent once every question is answered and before you act: title "As you decided, I will do this next", points listing what they decided and, one line per kind, the small steps that needed only their yes, with the actions "go ahead" and "change something" (type comment). Until then, mention those small steps in your lead-in. With no question to ask, send this confirmation right away; after a single question and nothing else pending, skip it and act.',
        'For a report:',
        ...DECISION_REPORT_RULES.map((rule) => `  - ${rule}`),
        ...(pick({ cli: 'cli' })
          ? [
              '  - Fields: `points: [{ label, text, note? }]` (up to 5), `actions: [{ key, label, type?: "resolve" | "comment", note?, points? }]`, `surface: { operations }` with the A2UI messages of one card (`lh card guide`), without buttons or inputs, up to 16 KB.',
            ]
          : []),
      ].join('\n'),
    native: ['requestDecisions'],
    title: 'Put calls and work to your requester',
  },
  reportProgress: {
    cli: '`lh channel post --progress -c "<one or two lines>"` (add `--needs-action` when the person must act)',
    group: 'conversation',
    guide: ({ pick }) =>
      `Your final answer is posted only when you finish, so on long work keep the person able to follow it with occasional updates where you are answering: they appear right away, wake no one and answer nothing. Pace them by time, not by step: at most one every three to five minutes of work, one or two lines each, and none at all on work that finishes within about five minutes, where the final answer is enough. Each update says something worth knowing: what you found or decided, a result so far (done of total on many items), a failure, a risk, or a change of plan. Never narrate what step you are on or are about to take ("正在…", "找到了，正在…", "now checking…"): if nothing worth knowing has happened since the last update, post none. The moment you need the person (a login, an approval, a 2FA prompt, a browser page to click), post it as needing action (${pick({ cli: '`--needs-action`', native: 'progress "action"; other updates are progress "update"' })}) whatever the pace, which notifies them: what to do, the link, and when it expires, read from the tool's output, never guessed; do not wait in silence. Once they have acted, confirm in one line that you got it and are going on. When something they granted (an auth window, a token, a "skip 2FA for 5 minutes") will lapse before the work is done, say so before it does and ask them to renew, instead of failing halfway. Say at once when you are blocked. Do not repeat updates in your final answer, which still carries the full result.`,
    nativeLabel: 'postMessage with progress',
    nativeRequires: ['postMessage'],
    title: 'Report progress on long work',
  },
  card: {
    cli: '`lh card guide` once for the component index (`--components Chart,Table` prints the full schemas), write the renderUI operations to card.json, then `lh card render --file card.json`',
    group: 'conversation',
    guide: () =>
      'For a report, metrics, a chart or a form. An invalid card prints the errors to fix; the same surfaceId again replaces it. It is posted with your answer, and a click on one of its buttons comes back to you as a reply.',
    title: 'Answer with a card',
  },
  fileUpload: {
    cli: '`lh file upload <path>`',
    group: 'conversation',
    guide: ({ has, pick }) =>
      pick({
        cli: 'Prints the `url` to put in your reply, so people in the cloud can open the file. Not needed for a picture whose `url` a tool result already gives.',
        native: `Neither your answer${has('postMessage') ? ' nor postMessage' : ''} takes attachments: write \`![short description](url)\` for a picture, or \`[file name](url)\` for another file, in the text itself. A picture a tool returned with its \`url\` is ready to use. A file that only has a path gets a \`url\` from the tool that reaches it, when you have one: exportFile for a sandbox file, readFile for an image.`,
      }),
    nativeLabel: 'Pictures and files in your messages',
    title: 'Show a file',
  },
  listThreads: {
    cli: '`lh channel thread list` (`--active` for those where your reply is queued or running)',
    cliCommands: ['channel thread list'],
    group: 'threads',
    guide: () =>
      'See every Thread, what it is about, and whether your reply there is queued, running or finished, with a running reply’s latest steps. Use it first whenever the person asks about progress or refers to work by position or topic, then map their words to Threads.',
    native: ['listThreads'],
    title: 'List Threads',
  },
  readThread: {
    cli: '`lh channel history --thread <threadId>`',
    group: 'threads',
    guide: () => 'Read another Thread as it is now, to report what it did or found.',
    nativeLabel: 'readMessages with threadId',
    nativeRequires: ['readMessages', 'listThreads'],
    title: 'Read another Thread',
  },
  readExchange: {
    cli: '`lh channel history --exchange <channelId>` (and `lh channel message <messageId> --exchange <channelId>`)',
    group: 'threads',
    guide: () =>
      'Read your conversation with another Agent (the `exchange` on your own report of its answer) as it is now, when a follow-up needs what it said or shared there.',
    nativeLabel: 'readMessages with channelId',
    // The conversation with another Agent only exists after asking it with sendMessage.
    nativeRequires: ['readMessages', 'sendMessage'],
    title: 'Read a conversation with another Agent',
  },
  createThread: {
    cli: '`lh channel thread create --title "<title>" -c "<self-contained request>"`',
    cliCommands: ['channel thread create'],
    group: 'threads',
    guide: () =>
      'Open a Thread for one piece of work and start it, e.g. to split work so parts run in parallel, or because the person asks for one or it needs several rounds of discussion. Give a short title and a self-contained request. When you open one for the request you are answering, you answer there in a new run, so here say in one sentence that it continues in that Thread and stop.',
    native: ['createThread'],
    title: 'Open a Thread',
  },
  gatherThread: {
    cli: '`lh channel thread gather --title "<title>"` (add message ids to choose them yourself, and `--requested` when the person asked for it)',
    cliCommands: ['channel thread gather'],
    group: 'threads',
    guide: () =>
      'Move the exchange you are in from the main timeline into a Thread, when it has turned into longer work that crowds out the others there, or because the person asks. It takes your requester’s latest messages and your answers unless you name others, keeps the first one on the main timeline, and does not interrupt you: keep working, and your answer is posted in that Thread. Your requester sees it and can undo it. Do not use it for a question you are about to finish, and never for what other people said to each other.',
    native: ['gatherThread'],
    title: 'Move this exchange into a Thread',
  },
  renameThread: {
    cli: '`lh channel thread rename [threadId] --title "<title>"` (omit `threadId` to rename the Thread you are answering in; add `--channel <channelId>` with your own login)',
    cliCommands: ['channel thread rename'],
    group: 'threads',
    guide: () =>
      'Rename a Thread when the person asks for a clearer title, or when a Thread opened from a long message needs a short topic title. Omit threadId to rename the Thread you are answering in.',
    native: ['renameThread'],
    title: 'Rename a Thread',
  },
  stopThread: {
    group: 'threads',
    guide: () => 'Stop a Thread’s work the person no longer wants.',
    native: ['stopThread'],
    title: 'Stop a Thread',
  },
  archiveThread: {
    cli: '`lh channel thread archive <threadId> --channel <channelId>` (`lh channel thread unarchive <threadId> --channel <channelId>` brings it back)',
    cliCommands: ['channel thread archive', 'channel thread unarchive'],
    group: 'threads',
    guide: () =>
      'Archive a finished Thread when the person, or a routine they set up, asks for it; your requester must be a member of the Channel, and an external member only a Thread they opened. Archive only Threads the request names or its rule clearly selects, never to tidy up on your own.',
    native: ['archiveThread'],
    title: 'Archive a Thread',
  },
  steerThread: {
    group: 'threads',
    guide: () =>
      'Change the course of work in a Thread without restarting it; a running reply takes the correction in at its next step. To "pause and change something", steer it with the change rather than stopping it.',
    native: ['steerThread'],
    title: 'Steer a Thread',
  },
  watchThreads: {
    group: 'threads',
    guide: ({ ref }) =>
      `Report progress on Threads at an interval when the person asks for regular updates; each report arrives as a new request for you on the main timeline. Answer a report briefly, from ${ref('listThreads')} and ${ref('readThread')}.`,
    native: ['watchThreads', 'unwatchThreads'],
    title: 'Watch Threads',
  },
  postMessage: {
    cli: '`lh channel post [-c "<self-contained message>"] [--card <card.json>]`: `--channel <channelId>` for another Channel, `--thread <threadId>` for a Thread (of this Channel, or of that one), `--user <userId>` for a person (`--user owner` for your owner); none of them for this Channel’s main timeline',
    cliCommands: ['channel post'],
    group: 'elsewhere',
    guide: ({ cards, pick, ref }) =>
      `Post as yourself where you are not answering: the main timeline or another Thread of this Channel, or another Channel you are a member of. Use it when the person asks you to publish something elsewhere (a Thread run asked to post its summary on the main timeline, a report that belongs in a team Channel), or to say something to someone: find them with ${ref('listChannels')} by their name, then post in a Channel you share with them, or pass their userId to post in their direct conversation with you (opened for them when needed; they reply to you there). To reach your owner (the person who made you), pass \`owner\` as the userId: no lookup is needed, and it works even when you answer someone through your owner's share. A message the requester asks you to send to a person goes to that person this way, not into a public Channel with an @-mention. When your owner asks, it reaches anyone they can message one-on-one, even someone who cannot use you yet: their reply then waits for your owner's approval (awaitingApproval in the result), so say so in your answer. \`@\` and a member's name in a Channel post mentions that member there, as in your answer: a person is notified and an Agent is woken to answer in that Channel, so this is how you hand work to an Agent in another Channel (a project's group Channel, say) where everyone sees it. Keep a public Channel post in plain language too: put long technical specs, file paths, symbols or raw logs in a document or issue and link it. Without an @mention it wakes no one. A scheduled or routine run that finds nothing new or nothing anyone needs to act on posts nothing: silence is the right report then.${
        cards
          ? pick({
              cli: ' A card you draw (`lh card render`) goes out with your answer, where you are answering; to put a card somewhere else, pass `--card <card.json>` directly (repeatable, `-` reads stdin; `-c` may be omitted), or draw it first and post — `lh channel post` carries unposted cards drawn in this run unless you pass `--no-cards` or `--card`, and `--surface-id <id>` names specific drawn cards (including ones already posted). A drawn card it posted is not posted again with your final answer.',
              native:
                ' A card you draw (lobe-a2ui renderUI) goes out with your answer, where you are answering; to put a card somewhere else, draw it first, then post: postMessage carries the cards you drew in this run and have not posted yet, and content may then be empty. A card it posted is not posted again, neither by a later postMessage nor with your final answer; name it in surfaceIds to post it again.',
            })
          : ''
      } When your answer tells where you posted, write the result's \`reference\` (\`<#…>\`) there, e.g. "已同步到 <#chn_…>": it shows as a chip that opens that conversation, so use it instead of the url, a Markdown link or the bare title. Never use it for where you are answering: your final answer is posted there; a progress update there goes through ${ref('reportProgress')}.`,
    native: ['postMessage'],
    title: 'Post elsewhere as yourself',
  },
};

/** The capability list, for coverage tests on both sides. */
export const CHANNEL_CAPABILITIES: Record<ChannelCapabilityId, ChannelCapability> = capabilities;

const ids = Object.keys(capabilities) as ChannelCapabilityId[];

/**
 * The `lobe-channel` APIs an external runtime may also call, through its LobeHub tools: those of the
 * capabilities its CLI guide explains, so it is never offered one without being told when to use it.
 */
export const CHANNEL_CLI_TOOL_APIS: ReadonlySet<string> = new Set(
  Object.values(CHANNEL_CAPABILITIES).flatMap(({ cli, native }) => (cli && native) || []),
);

/** Options of {@link buildChannelToolGuide}. */
export interface ChannelToolGuideOptions {
  /**
   * Native only: the `lobe-channel` APIs the run can call, when a policy (an Agent Share visitor
   * run) narrows the tool. Capabilities needing any other API are left out, and so are the
   * sentences of the rest that send the model to one of them. Absent means every API.
   */
  allowedNativeApis?: readonly string[];
  /**
   * Whether the run can draw cards with `lobe-a2ui`; when it cannot, the guide does not explain how
   * a post carries them. Default true.
   */
  canDrawCards?: boolean;
}

const availableIn = (
  capability: ChannelCapability,
  runtime: ChannelRuntime,
  allowedNativeApis?: ReadonlySet<string>,
) => {
  if (runtime === 'cli') return !!capability.cli || !capability.native;
  if (!capability.native && !capability.nativeLabel) return false;
  if (!allowedNativeApis) return true;
  return (capability.native ?? capability.nativeRequires ?? []).every((api) =>
    allowedNativeApis.has(api),
  );
};

const nativeName = (capability: ChannelCapability) =>
  capability.nativeLabel ?? capability.native!.join(' / ');

type GroupHeading = string | ((context: GuideContext) => string);

const GROUP_HEADINGS: Record<ChannelCapabilityGroup, Record<ChannelRuntime, GroupHeading>> = {
  conversation: {
    cli: 'You reach this Channel with the `lh` CLI (when LOBEHUB_CLI is set, run that executable instead of the global `lh`). Add `--json` to every command. When you have the `lobehub_exec` tool, most of these actions are also available there as `lobe-channel` tools: `lobehub_search` with category `lobe-channel` lists them. Either way does the same, for the same reasons given here; do each action once.',
    native: ({ has }) =>
      `You can read the public history of your current LobeHub Channel conversation on demand${has('sendMessage') ? ", and ask Agents in your requester's other Channels" : ''}.`,
  },
  elsewhere: {
    cli: '**Posting elsewhere as yourself.**',
    native: '**Posting elsewhere as yourself.**',
  },
  threads: {
    cli: '**Parallel work in Threads.** Each Thread of this Channel is a separate conversation where you can answer in parallel. When the person talks about "the tasks" or "the first one / the third one", they usually mean your replies in this Channel\'s Threads; act on them directly, not by creating tasks:',
    native:
      '**Parallel work in Threads.** Each Thread of this Channel is a separate conversation where you can answer in parallel. When the person talks about "the tasks" or "the first one / the third one", they usually mean your replies in this Channel\'s Threads; act on them directly, not by creating tasks:',
  },
};

/** Native only: the CLI cannot stop or steer a Thread, so the example would name what it lacks. */
const GROUP_FOOTERS: Partial<
  Record<ChannelCapabilityGroup, Partial<Record<ChannelRuntime, string>>>
> = {
  threads: {
    native:
      'Several instructions in one message (stop one, steer another, split a third, report on a fourth) are carried out together in one turn; then say in one short list what you did for each.',
  },
};

/**
 * The tool guide for one runtime, grouped like the builtin tool's system role: a bullet per
 * capability that runtime has, naming its tool (native) or its intent and command (CLI).
 */
export const buildChannelToolGuide = (
  runtime: ChannelRuntime,
  { allowedNativeApis, canDrawCards = true }: ChannelToolGuideOptions = {},
): string => {
  const allowed =
    runtime === 'native' && allowedNativeApis ? new Set(allowedNativeApis) : undefined;
  const listed = (capability: ChannelCapability) => availableIn(capability, runtime, allowed);
  const context: GuideContext = {
    cards: canDrawCards,
    has: (id) => listed(capabilities[id]),
    pick: (text) => text[runtime] ?? '',
    ref: (id) => {
      const capability: ChannelCapability = capabilities[id];
      if (runtime === 'native')
        return capability.native || capability.nativeLabel
          ? nativeName(capability)
          : capability.title;
      return capability.cli ? capability.cli.match(/`[^`]+`/)![0] : capability.title;
    },
  };
  const bullet = (capability: ChannelCapability) => {
    const guide = capability.guide(context);
    if (runtime === 'native') return `- **${nativeName(capability)}**: ${guide}`;
    return capability.cli
      ? `- **${capability.title}**: ${capability.cli}. ${guide}`
      : `- **${capability.title}**: ${guide}`;
  };
  return (['conversation', 'threads', 'elsewhere'] as const)
    .flatMap((group) => {
      const items = ids
        .map((id) => capabilities[id] as ChannelCapability)
        .filter((capability) => capability.group === group && listed(capability));
      if (!items.length) return [];
      const heading = GROUP_HEADINGS[group][runtime];
      return [
        typeof heading === 'function' ? heading(context) : heading,
        ...items.map(bullet),
        GROUP_FOOTERS[group]?.[runtime] ?? [],
      ];
    })
    .flat()
    .join('\n');
};
