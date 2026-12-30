interface ModelPair {
  model?: string;
  provider?: string;
}

/**
 * The model/provider a client-mode send records on its assistant placeholder.
 *
 * The client run executes on the topic's pinned model (see `resolveClientRunConfig`): the
 * one this send pins on the topic it creates (a model deep link or a carried-over
 * `pendingNewTopicModel` included), or the one an existing topic was switched to. Recording
 * the agent default instead makes the reply's model tag name a model that never answered.
 * Without a pin the run uses the agent's own model, so the agent pair is kept.
 */
export const resolveAssistantRunModel = (agentModel: ModelPair, topicModel?: ModelPair) =>
  topicModel?.model
    ? { model: topicModel.model, provider: topicModel.provider || agentModel.provider }
    : { model: agentModel.model, provider: agentModel.provider };
