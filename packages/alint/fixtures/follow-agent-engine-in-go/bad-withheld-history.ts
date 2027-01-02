// @ts-nocheck — alint calibration fixture, not production code.

/** Replays the snapshots stored with earlier messages of the conversation. */
export const withReplays = (messages, snapshots, revoked: Set<string>) =>
  messages.map((message) => {
    const snapshot = snapshots.get(message.id);
    if (!snapshot) return message;

    // alint-expect
    const kept = snapshot.blocks.filter((block) => !block.sources.some((id) => revoked.has(id)));

    return { ...message, replay: { ...snapshot, blocks: kept } };
  });
