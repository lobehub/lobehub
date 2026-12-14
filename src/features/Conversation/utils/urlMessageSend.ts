/**
 * `?message=` on a conversation URL has two meanings:
 *
 * - The app opened it itself (⌘K "Ask AI", sending to a picked agent): the
 *   user already pressed Enter on that text, so the conversation sends it.
 * - Anything else (a link from a website, a bookmark, a pasted URL): the text
 *   only lands in the composer, and the user decides whether to send it.
 *
 * The app marks its own navigation here right before it happens. The mark
 * lives in memory only, so a link opened from outside the running app can
 * never carry one. It names the agent the navigation targets, only the latest
 * mark is kept, and it expires shortly after, so a navigation that never
 * arrived cannot make a later link with the same text send.
 */
interface PendingSend {
  agentId: string;
  expiresAt: number;
  message: string;
}

/** Long enough for a slow conversation load, short enough not to outlive it. */
export const URL_MESSAGE_SEND_TTL_MS = 60_000;

let pendingSend: PendingSend | null = null;

const matches = (agentId: string, message: string) =>
  !!pendingSend &&
  pendingSend.agentId === agentId &&
  pendingSend.message === message &&
  Date.now() <= pendingSend.expiresAt;

/**
 * Path to `agentId`'s conversation that sends `message` once it opens. Use it
 * only for a message the user just submitted inside the app.
 */
export const buildAgentSendMessagePath = (agentId: string, message: string) => {
  pendingSend = { agentId, expiresAt: Date.now() + URL_MESSAGE_SEND_TTL_MS, message };
  return `/agent/${agentId}?message=${encodeURIComponent(message)}`;
};

/** Whether the app opened this agent's `?message=` to be sent. */
export const isUrlMessageSendRequested = (agentId: string, message: string) =>
  matches(agentId, message);

/** Drops the send mark for this agent's `message`; returns whether it was valid. */
export const consumeUrlMessageSend = (agentId: string, message: string) => {
  const valid = matches(agentId, message);
  if (valid || (pendingSend && Date.now() > pendingSend.expiresAt)) pendingSend = null;
  return valid;
};
