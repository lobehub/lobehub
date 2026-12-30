/**
 * Cards a user closed for good (a delivered plan's card, a one-off notice), kept on the account so
 * every client stops showing them. Each card is named by a key its client chooses, prefixed by the
 * kind of card (`coding-plan-delivered:<planId>`), so unrelated cards share one list.
 */

/** How many keys are kept: the oldest are dropped first, as their cards are long gone. */
export const MAX_DISMISSED_CARDS = 500;

/** The longest key accepted. */
export const MAX_DISMISSED_CARD_KEY_LENGTH = 256;

/** Union of the stored and new keys, newest last, capped at {@link MAX_DISMISSED_CARDS}. */
export const mergeDismissedCards = (current: string[], added: string[]): string[] => {
  const fresh = added.filter(
    (key, index) => !current.includes(key) && added.indexOf(key) === index,
  );
  return fresh.length === 0 ? current : [...current, ...fresh].slice(-MAX_DISMISSED_CARDS);
};
