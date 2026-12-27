export interface ExpertiseHistoryWorkflowPayload {
  agentId: string;
  cursor?: { lastActivityAt: string; topicId: string };
  /** Optional explicit topic subset, validated and ordered chronologically before scheduling. */
  topicIds?: string[];
  userId: string;
  workspaceId?: string;
}

export interface ExpertiseHistoryTopicWorkflowPayload {
  agentId: string;
  topicId: string;
  userId: string;
  workspaceId?: string;
}
