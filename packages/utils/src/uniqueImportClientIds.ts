interface ImportedMessage {
  clientId: string;
  parentClientId?: string | null;
}

/**
 * Give every message of one imported chain its own `clientId`.
 *
 * Transcript client ids are partly built from tool call ids, and those come from
 * the model provider: some (Kimi, for one) number the calls of every step from
 * zero, so one session carries the same id many times. The importer keys rows by
 * `clientId`, and two rows sharing one would also share a primary key.
 *
 * The first message keeps its id, so sessions imported before still match; the
 * n-th repeat becomes `<id>~<n>`. A parent reference follows the closest earlier
 * message with that id. The result only depends on the order of the messages, so
 * importing a longer version of the same transcript yields the same ids, and
 * running it again on its own output changes nothing.
 */
export const uniqueImportClientIds = <T extends ImportedMessage>(messages: T[]): T[] => {
  const ids = new Set(messages.map((message) => message.clientId));
  if (ids.size === messages.length) return messages;

  const occurrences = new Map<string, number>();
  const latest = new Map<string, string>();

  return messages.map((message) => {
    const parentClientId = message.parentClientId
      ? (latest.get(message.parentClientId) ?? message.parentClientId)
      : message.parentClientId;

    let occurrence = (occurrences.get(message.clientId) ?? 0) + 1;
    let clientId = message.clientId;
    if (occurrence > 1) {
      while (ids.has(`${message.clientId}~${occurrence}`)) occurrence++;
      clientId = `${message.clientId}~${occurrence}`;
      ids.add(clientId);
    }
    occurrences.set(message.clientId, occurrence);
    latest.set(message.clientId, clientId);

    return { ...message, clientId, parentClientId };
  });
};
