import { type ChatTopicBotContext, RequestTrigger } from '@lobechat/types';

/** Entry points where the prompt is what a signed-in person typed: the composer and the CLI. */
const DIRECT_USER_TRIGGERS = new Set<string>([RequestTrigger.Chat, RequestTrigger.Cli]);

export interface DirectUserTurnInput {
  /** Set when another agent launched the run. */
  agentSender?: unknown;
  appContext?: {
    isolationThread?: boolean;
    isSubAgent?: boolean;
    orchestrationRole?: 'member' | 'supervisor';
  };
  /** Set when the message came in through an IM bot. */
  botContext?: Pick<ChatTopicBotContext, 'isOwner'>;
  trigger?: string;
}

/**
 * Whether a turn's prompt is the run user's own words.
 *
 * `agent.user.message` is read as feedback from `userId` and may be written to that user's memory
 * or an agent's skills. Many runs carry someone else's text in the prompt while still running as
 * the user: a Channel run embeds other members' and agents' messages, a task or schedule sends a
 * stored instruction, a sub-agent gets its parent's instruction under an inherited `chat` trigger.
 *
 * An allowlist on purpose: a new or unnamed trigger stays out until someone decides it is a
 * person speaking.
 */
export const isDirectUserTurn = ({
  agentSender,
  appContext,
  botContext,
  trigger,
}: DirectUserTurnInput): boolean => {
  if (agentSender) return false;
  if (appContext?.isSubAgent || appContext?.isolationThread) return false;
  if (appContext?.orchestrationRole === 'member') return false;
  // Anyone in the chat can message a bot; only its verified owner is the run user.
  if (botContext || trigger === RequestTrigger.Bot) return botContext?.isOwner === true;

  return !!trigger && DIRECT_USER_TRIGGERS.has(trigger);
};
