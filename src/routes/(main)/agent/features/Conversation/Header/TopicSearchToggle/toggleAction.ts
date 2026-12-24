export interface TopicSearchToggleState {
  paneActive: boolean;
  showRightPanel: boolean;
}

export const isTopicSearchToggleActive = ({
  paneActive,
  showRightPanel,
}: TopicSearchToggleState): boolean => showRightPanel && paneActive;

export const resolveTopicSearchToggleAction = (state: TopicSearchToggleState): 'close' | 'open' =>
  isTopicSearchToggleActive(state) ? 'close' : 'open';
