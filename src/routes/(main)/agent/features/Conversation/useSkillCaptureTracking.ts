import { useCallback, useEffect, useState } from 'react';

import { trackProductUsageEvent } from '@/libs/analytics/productUsageEvent';

/**
 * Analytics of the "Save as skill" entry: how often the offer is shown and what people do with
 * it. What the run itself produced is read from the topic's `skillCapture` state on the server.
 *
 * Properties are counts and an spm only: no agent, topic, tool name or message content.
 */
const SKILL_CAPTURE_EVENTS = {
  dismissed: { name: 'skill_capture_dismissed', spm: 'chat.skill_capture.dismiss.clicked' },
  offerShown: { name: 'skill_capture_offer_shown', spm: 'chat.skill_capture.offer.shown' },
  saveClicked: { name: 'skill_capture_save_clicked', spm: 'chat.skill_capture.save.clicked' },
  saveFailed: { name: 'skill_capture_save_failed', spm: 'chat.skill_capture.save.failed' },
  viewClicked: { name: 'skill_capture_view_clicked', spm: 'chat.skill_capture.view.clicked' },
  watchClicked: { name: 'skill_capture_watch_clicked', spm: 'chat.skill_capture.watch.clicked' },
} as const;

/**
 * Topics whose offer was already counted since the page loaded. Kept outside the component: the
 * bar unmounts while a reply generates, and one offer must not count again after every reply.
 */
const countedOfferTopics = new Set<string>();

/** Share of the offer that must be on screen before it counts as shown. */
const OFFER_VISIBLE_RATIO = 0.5;

interface SkillCaptureTrackingInput {
  /** True while the entry shows the offer itself, not a running or finished state. */
  isOffer: boolean;
  /** Topics that share the workflow; 0 once the entry has a state, and then not reported. */
  topicCount: number;
  topicId: string;
}

export const useSkillCaptureTracking = ({
  isOffer,
  topicCount,
  topicId,
}: SkillCaptureTrackingInput) => {
  const [offerElement, offerRef] = useState<HTMLElement | null>(null);

  const track = useCallback(
    (event: keyof typeof SKILL_CAPTURE_EVENTS, properties?: { retry?: boolean }) => {
      const { name, spm } = SKILL_CAPTURE_EVENTS[event];
      // Honors the user's telemetry setting, and never rejects into the save flow.
      void trackProductUsageEvent({
        name,
        properties: { spm, ...(topicCount > 0 && { topic_count: topicCount }), ...properties },
      });
    },
    [topicCount],
  );

  // The message list renders its footer up to a screen ahead of the viewport, so a mounted offer
  // may never have been seen. Count it once at least half of it is on screen.
  useEffect(() => {
    if (!isOffer || !offerElement || countedOfferTopics.has(topicId)) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        countedOfferTopics.add(topicId);
        track('offerShown');
      },
      { threshold: OFFER_VISIBLE_RATIO },
    );
    observer.observe(offerElement);

    return () => observer.disconnect();
  }, [isOffer, offerElement, topicId, track]);

  return { offerRef, track };
};
