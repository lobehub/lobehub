/** Persisted in `users.agent_onboarding`: the active onboarding topic and completion stamp. */
export interface UserAgentOnboarding {
  activeTopicId?: string;
  finishedAt?: string;
  version: number;
}
