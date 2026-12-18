export interface WhatsNewDecision {
  markSeen: string[];
  show: string[];
}

interface WhatsNewInput {
  /** Account creation time in ms; undefined until the user state reports it. */
  createdAt?: number;
  hasConversation: boolean;
  includeNewUsers?: Record<string, boolean>;
  ready: boolean;
  /** Per-slug cutoff in ms: only accounts created before it may see the item. */
  registeredBefore?: Record<string, number>;
  relevant: Record<string, boolean>;
  seen: string[];
}

const NONE: WhatsNewDecision = { markSeen: [], show: [] };

export const decideWhatsNew = ({
  createdAt,
  hasConversation,
  includeNewUsers,
  ready,
  registeredBefore,
  relevant,
  seen,
}: WhatsNewInput): WhatsNewDecision => {
  if (!ready) return NONE;

  const unseen = Object.keys(relevant).filter((slug) => !seen.includes(slug));
  if (unseen.length === 0) return NONE;

  const markSeen: string[] = [];
  const show: string[] = [];

  for (const slug of unseen) {
    const cutoff = registeredBefore?.[slug];
    if (cutoff !== undefined) {
      // Without the account's creation time it is unknown whether the item applies; decide later.
      if (createdAt === undefined) continue;
      // An account created after the change never knew the old behavior.
      if (createdAt >= cutoff) {
        markSeen.push(slug);
        continue;
      }
    }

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
