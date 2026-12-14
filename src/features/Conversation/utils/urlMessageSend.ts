/**
 * `?message=` on a conversation URL has two meanings:
 *
 * - The app opened it itself (⌘K "Ask AI", sending to a picked agent): the
 *   user already pressed Enter on that text, so the conversation sends it.
 * - Anything else (a link from a website, a bookmark, a pasted URL): the text
 *   only lands in the composer, and the user decides whether to send it.
 *
 * The app marks its own links here before navigating. The mark lives in memory
 * only, so a link opened from outside the running app can never carry one.
 */
const pendingSends = new Set<string>();

/**
 * Path to a conversation that sends `message` once it opens. Use it only for a
 * message the user just submitted inside the app.
 */
export const buildSendMessagePath = (path: string, message: string) => {
  pendingSends.add(message);
  return `${path}?message=${encodeURIComponent(message)}`;
};

/** Whether this `?message=` was opened by the app to be sent. */
export const isUrlMessageSendRequested = (message: string) => pendingSends.has(message);

/** Drops the send mark for `message`; returns whether there was one. */
export const consumeUrlMessageSend = (message: string) => pendingSends.delete(message);
