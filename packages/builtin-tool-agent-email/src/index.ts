export { AgentEmailManifest } from './manifest';
export {
  AGENT_EMAIL_OUTBOUND_AUDIT,
  agentEmailOutboundAudit,
  createAgentEmailOutboundAudit,
} from './outboundAudit';
export { systemPrompt } from './systemRole';
export {
  AgentEmailApiName,
  AgentEmailIdentifier,
  type CreateMailboxArgs,
  type CreateMailboxResult,
  type ListMailboxesArgs,
  type ListMailboxesResult,
  type MailSummary,
  type ReadInboxArgs,
  type ReadMessageArgs,
  type ReadMessageResult,
  type ReadThreadArgs,
  type SearchMessagesArgs,
  type SearchMessagesResult,
  type SendMessageArgs,
  type SendMessageResult,
  type WaitForMessageArgs,
  type WaitForMessageResult,
} from './types';
