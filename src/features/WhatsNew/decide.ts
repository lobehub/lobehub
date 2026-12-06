export interface WhatsNewDecision {
  markSeen: string[];
  show: string[];
}

interface WhatsNewInput {
  hasConversation: boolean;
  ready: boolean;
  relevant: Record<string, boolean>;
  seen: string[];
}

const NONE: WhatsNewDecision = { markSeen: [], show: [] };

export const decideWhatsNew = ({
  hasConversation,
  ready,
  relevant,
  seen,
}: WhatsNewInput): WhatsNewDecision => {
  if (!ready) return NONE;

  const unseen = Object.keys(relevant).filter((slug) => !seen.includes(slug));
  if (unseen.length === 0) return NONE;

  // A newcomer never knew the old behavior, so every pending item is acknowledged silently.
  if (!hasConversation) return { markSeen: unseen, show: [] };

  return {
    markSeen: unseen.filter((slug) => !relevant[slug]),
    show: unseen.filter((slug) => relevant[slug]),
  };
};
