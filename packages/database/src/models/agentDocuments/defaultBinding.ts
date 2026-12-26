import {
  AgentAccess,
  DocumentLoadFormat,
  DocumentLoadPosition,
  DocumentLoadRule,
  PolicyLoad,
} from './types';

/**
 * What a new `agent_documents` row carries when nobody chose otherwise: the agent has
 * full access, and the document is listed in its index and read on demand.
 */
export const DEFAULT_AGENT_DOCUMENT_BINDING = {
  accessPublic: 0,
  accessSelf:
    AgentAccess.EXECUTE |
    AgentAccess.LIST |
    AgentAccess.READ |
    AgentAccess.WRITE |
    AgentAccess.DELETE,
  accessShared: 0,
  policyLoad: PolicyLoad.PROGRESSIVE,
  policyLoadFormat: DocumentLoadFormat.RAW,
  policyLoadPosition: DocumentLoadPosition.BEFORE_FIRST_USER,
  policyLoadRule: DocumentLoadRule.ALWAYS,
};
