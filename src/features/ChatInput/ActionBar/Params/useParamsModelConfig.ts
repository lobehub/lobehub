import { useAgentModelSelection } from '../../hooks/useAgentModelSelection';
import { useTopicModel } from '../../hooks/useEffectiveModel';

export const useParamsModelConfig = (agentId: string) => {
  const { model: selectedAgentModel, provider: selectedAgentProvider } =
    useAgentModelSelection(agentId);
  const topicModel = useTopicModel();
  const model = topicModel?.model ?? selectedAgentModel;
  const provider = topicModel?.model ? topicModel.provider : selectedAgentProvider;

  return { model, provider };
};
