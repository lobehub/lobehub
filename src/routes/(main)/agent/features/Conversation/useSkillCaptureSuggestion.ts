import type { TopicSkillCaptureState } from '@lobechat/types';

import { useClientDataSWR } from '@/libs/swr';
import { agentSignalService } from '@/services/agentSignal';

type SkillCaptureSuggestion = Awaited<
  ReturnType<typeof agentSignalService.getSkillCaptureSuggestion>
>;

/** How often a running capture re-checks its topic state, at first and once it runs long. */
const RUNNING_REFRESH_MS = 5000;
const LONG_RUNNING_REFRESH_MS = 30_000;
const LONG_RUNNING_AFTER_MS = 3 * 60_000;
/** Past this the bar stops polling; reopening the conversation checks again. */
const REFRESH_TIMEOUT_MS = 30 * 60_000;

/** Poll interval for a capture state: backs off, then stops; settled states never poll. */
const getRefreshInterval = (state?: TopicSkillCaptureState) => {
  if (state?.status !== 'running') return 0;
  const elapsed = Date.now() - new Date(state.at).getTime();
  if (elapsed > REFRESH_TIMEOUT_MS) return 0;

  return elapsed > LONG_RUNNING_AFTER_MS ? LONG_RUNNING_REFRESH_MS : RUNNING_REFRESH_MS;
};
/** Whether the bar has anything to say; a dismissed or ineligible workflow shows nothing. */
const hasContent = ({ eligible, state }: SkillCaptureSuggestion) =>
  state ? state.status !== 'dismissed' : eligible;

/**
 * Loads the "Save as skill" entry of a topic.
 *
 * The caller mounts the bar only when `suggestion` is set. An always-mounted bar that renders
 * nothing still occupies a row at the end of the virtualized message list, which re-measures
 * on every chunk of a streaming reply.
 *
 * @param params.enabled - Pass `false` while a reply is generating: nothing is fetched or
 * offered mid-run, and turning it back on re-checks the finished turn.
 */
export const useSkillCaptureSuggestion = ({
  agentId,
  enabled,
  topicId,
}: {
  agentId?: string;
  enabled: boolean;
  topicId?: string | null;
}) => {
  const { data, mutate } = useClientDataSWR<SkillCaptureSuggestion>(
    enabled && agentId && topicId ? ['skill-capture-suggestion', agentId, topicId] : null,
    () => agentSignalService.getSkillCaptureSuggestion({ agentId: agentId!, topicId: topicId! }),
    {
      refreshInterval: (latest) => getRefreshInterval(latest?.state),
      refreshWhenHidden: false,
      revalidateOnFocus: false,
    },
  );

  return { mutate, suggestion: data && hasContent(data) ? data : undefined };
};

export type SkillCaptureSuggestionResult = ReturnType<typeof useSkillCaptureSuggestion>;
