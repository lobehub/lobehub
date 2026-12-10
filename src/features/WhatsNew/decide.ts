export interface WhatsNewDecision {
  markSeen: string[];
  show: string[];
}

interface WhatsNewInput {
  hasConversation: boolean;
<<<<<<< HEAD
  includeNewUsers?: Record<string, boolean>;
=======
>>>>>>> origin/main
  ready: boolean;
  relevant: Record<string, boolean>;
  seen: string[];
}

const NONE: WhatsNewDecision = { markSeen: [], show: [] };

export const decideWhatsNew = ({
  hasConversation,
<<<<<<< HEAD
  includeNewUsers,
=======
>>>>>>> origin/main
  ready,
  relevant,
  seen,
}: WhatsNewInput): WhatsNewDecision => {
  if (!ready) return NONE;

  const unseen = Object.keys(relevant).filter((slug) => !seen.includes(slug));
  if (unseen.length === 0) return NONE;

<<<<<<< HEAD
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
=======
  // A newcomer never knew the old behavior, so every pending item is acknowledged silently.
  if (!hasConversation) return { markSeen: unseen, show: [] };

  return {
    markSeen: unseen.filter((slug) => !relevant[slug]),
    show: unseen.filter((slug) => relevant[slug]),
  };
>>>>>>> origin/main
};
