export interface WhatsNewDecision {
  markSeen: string[];
  show: string[];
}

interface WhatsNewInput {
  hasConversation: boolean;
  includeNewUsers?: Record<string, boolean>;
  ready: boolean;
  relevant: Record<string, boolean>;
  seen: string[];
}

const NONE: WhatsNewDecision = { markSeen: [], show: [] };

export const decideWhatsNew = ({
  hasConversation,
  includeNewUsers,
  ready,
  relevant,
  seen,
}: WhatsNewInput): WhatsNewDecision => {
  if (!ready) return NONE;

  const unseen = Object.keys(relevant).filter((slug) => !seen.includes(slug));
  if (unseen.length === 0) return NONE;

  const markSeen: string[] = [];
  const show: string[] = [];

  for (const slug of unseen) {
    // A newcomer never knew the old behavior, so returning-only items are acknowledged silently.
    if (!hasConversation && !includeNewUsers?.[slug]) {
      markSeen.push(slug);
      continue;
    }

    if (relevant[slug]) {
      show.push(slug);
    } else {
      markSeen.push(slug);
    }
  }

  return { markSeen, show };
};
