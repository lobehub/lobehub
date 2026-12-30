import { useTopicModelSwitch } from '@/features/ChatInput/ActionBar/Model/useTopicModelSwitch';
import { useAgentId } from '@/features/ChatInput/hooks/useAgentId';
import { useAgentModelSelection } from '@/features/ChatInput/hooks/useAgentModelSelection';

/**
 * The model a copilot composer shows and switches. A run uses the model its
 * topic pins, so an open conversation reads and writes that pin; only a blank
 * one edits the agent selection.
 */
export const useCopilotModel = () => {
  const selection = useAgentModelSelection(useAgentId());
  const { model, provider, switchModel } = useTopicModelSwitch(selection);

  return { ...selection, model, provider, switchModel };
};
