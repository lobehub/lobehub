import { isGoalPrompt } from '@lobechat/builtin-tool-goal';

import type { HeteroOperationCapability } from '@/libs/trpc/utils/internalJwt';

/**
 * What a heterogeneous run's operation token may do.
 *
 * `goal:manage` lets the CLI create a goal the agent supervises from this
 * conversation (`lh goal create --conversation`), or bind an existing one to it
 * (`lh goal bind-topic`, which the `/goal` instructions route a named goal to). The token is exposed to the
 * always-installed CLI, so it follows who started the run, not what it says:
 * a turn the user sent (a chat message, or one they scheduled) gets it however
 * they word the ask, since users say "run a goal" as often as they type `/goal`.
 * Runs the server starts on its own — Task runs, goal planning and supervision
 * turns, background-result deliveries, cron, inbox and SCM wakeups — and
 * Channel or bot messages, whose sender may not be the owner, get it only from
 * an explicit `/goal`. That keeps a goal from spawning goals of its own. A goal
 * a user-sent run creates binds to that user's topic, where its tray shows it.
 *
 * `channel:read` and `channel:message` let a Channel dispatch read its own conversation
 * (`lh channel history|message`) and ask Agents in the requester's other Channels
 * (`lh channel list|send`), as the requester, never as the device owner. Only a Channel run gets
 * them: asking another Agent needs a Channel to bring what it concludes back to.
 *
 * `channel:post` gives a run outside a Channel the directory and explicit-target text posts as
 * the running Agent (`lh channel list|post`), whoever or whatever started it: the user's turn, a
 * Task, a schedule, another Agent's message, a webhook. It grants no Channel history, progress
 * updates or Agent asks. Only a run that answers someone other than its user goes without: a share
 * visitor's, and a bot conversation's when the sender is not the bot's owner.
 *
 * `channel:browse` lets a Task run read the group Channels both its person and the Agent are in
 * (`lh channel list|history|message|thread list`), and no more.
 *
 * `acceptance:evidence` lets a Task run file evidence into its own verification
 * round (`lh acceptance run result submit|ingest --operation`). That round is
 * owned by the operation's creator, so on a device logged in as another member
 * the token is the only identity that can reach it. Only a Task run has a
 * round to file into.
 *
 * `work:write` lets every run register the files and links it produced as Work
 * cards under its reply (`lh work create|update`). The Work lands in the run's
 * own topic; a share visitor's run included, whose Works stay fenced to that
 * visitor topic exactly like the ones its completion scan registers.
 *
 * `caller:act` lets the agent's own `lh` commands use ordinary user endpoints
 * as the user who started the run, in the run's workspace, while the run lasts.
 * Without it they were refused, and on a shared device the only other identity
 * at hand is the login of whoever enrolled it. A share visitor's run never gets
 * it: the visitor is not a member who may act in the workspace.
 *
 * `tools:exec` lets the run search and execute its agent's LobeHub tools through
 * the builtin MCP (`lobehub_search` / `lobehub_exec`), under the same per-agent
 * tool policy a native run dispatches with. A share visitor's run never gets it:
 * those tools act with the creator's data and connectors.
 *
 * `vault:request` lets a run the user sent in their own conversation post a
 * credential card there (`lh vault request`): they save or allow the keys on it,
 * and the agent's next run in that conversation gets them in its environment.
 * Only that run gets it, for the same reason as `goal:manage`: a Task run, a
 * server-started run, a turn another agent sent and a share visitor's run do
 * not answer the owner's own words, and a Channel run asks on the Channel's own
 * card (`channel:read`).
 *
 * Renewal copies the minted claims, so a run never gains any of them later.
 */
export const heteroOperationCapabilities = (
  prompt: unknown,
  options: {
    /**
     * The turn answers a message another agent, a bot user or a provider event put in the
     * owner's topic (`metadata.agentSender`, `botSender`, `externalOrigin`), not words the owner
     * typed: it never asks for keys.
     */
    agentSent?: boolean;
    /** The turn answers someone in a bot conversation who is not the bot's owner. */
    botGuest?: boolean;
    channel?: boolean;
    /** Whether this deployment provides Channels to the requester. */
    channelsEnabled?: boolean;
    /**
     * A share visitor drives the run. It gets only the run's own callbacks:
     * a goal or acceptance round it created would belong to the creator.
     */
    shareVisitor?: boolean;
    taskId?: string;
    /** The Task itself started the run, unlike a person's turn in its topic. */
    taskRun?: boolean;
    /** The run answers a message the user sent: a chat turn or one they scheduled. */
    userTurn?: boolean;
  } = {},
): HeteroOperationCapability[] => {
  if (options.shareVisitor)
    return [
      'hetero:ingest',
      ...(options.channel ? (['channel:owner'] as const) : []),
      'hetero:finish',
      'hetero:intervention:read',
      'work:write',
    ];

  const directUserTurn = !!options.userTurn && !options.channel && !options.taskId;
  const ownTopicTurn = directUserTurn && !options.agentSent;
  return [
    'caller:act',
    'hetero:ingest',
    ...(options.channel ? (['channel:read', 'channel:message'] as const) : []),
    'hetero:finish',
    'hetero:intervention:read',
    ...(isGoalPrompt(prompt) || directUserTurn ? (['goal:manage'] as const) : []),
    ...(options.taskId ? (['acceptance:evidence'] as const) : []),
    ...(options.taskId && !options.channel && !options.agentSent && options.channelsEnabled
      ? ([...(options.taskRun ? (['channel:browse'] as const) : []), 'channel:decide'] as const)
      : []),
    'tools:exec',
    ...(!options.channel && !options.botGuest && options.channelsEnabled
      ? (['channel:post'] as const)
      : []),
    ...(ownTopicTurn ? (['vault:request'] as const) : []),
    'work:write',
  ];
};
