import type { ShareChatServiceApi } from '@/services/shareChat';

/**
 * Business slot: the visitor-facing chat API of a shared Agent. This build has no Agent sharing
 * (no visitor ever reaches a share conversation), so every call rejects; a deployment with
 * sharing overrides this module with the real client.
 */
const unavailable = async (): Promise<never> => {
  throw new Error('Agent sharing is not available');
};

export const shareChatService: ShareChatServiceApi = {
  abortUpload: async () => {},
  createFile: unavailable,
  createUploadUrl: unavailable,
  execAgentTask: unavailable,
  getDocument: unavailable,
  getMessages: unavailable,
  getTopics: unavailable,
  interruptTask: unavailable,
  issueGatewayUserToken: unavailable,
  refreshGatewayToken: unavailable,
  removeFile: unavailable,
  resolveInterventionBySource: unavailable,
  setQueuedMessages: unavailable,
  stopPendingApproval: unavailable,
  submitHeteroIntervention: unavailable,
};
