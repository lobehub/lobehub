import { useCallback, useEffect } from 'react';

import { useAnalytics } from '@/libs/analytics/client';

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

interface SkillCaptureTrackingInput {
  /** True while the offer itself (not a running or finished state) is on screen. */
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
  const { analytics } = useAnalytics();

  const track = useCallback(
    (event: keyof typeof SKILL_CAPTURE_EVENTS, properties?: { retry?: boolean }) => {
      const { name, spm } = SKILL_CAPTURE_EVENTS[event];
      try {
        void analytics?.track({
          name,
          properties: { spm, ...(topicCount > 0 && { topic_count: topicCount }), ...properties },
        });
      } catch {
        // Tracking must never get in the way of saving the skill.
      }
    },
    [analytics, topicCount],
  );

  useEffect(() => {
    if (!isOffer || !analytics || countedOfferTopics.has(topicId)) return;
    countedOfferTopics.add(topicId);
    track('offerShown');
  }, [analytics, isOffer, topicId, track]);

  return track;
};
