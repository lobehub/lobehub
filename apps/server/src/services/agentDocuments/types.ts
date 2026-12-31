import type {
  AgentDocumentPolicy,
  DocumentLoadPosition,
  DocumentLoadRules,
  PolicyLoad,
} from '@lobechat/agent-templates';
import type { DocumentWriteSource } from '@lobechat/types';

import type { AgentDocument } from '@/database/models/agentDocuments';

export type MoveAgentDocumentStatus = 'failed' | 'moved' | 'unchanged';

export interface MoveAgentDocumentResult {
  documentId?: string;
  error?: string;
  /** The agent-document row id when resolved, otherwise the reference the caller passed. */
  id: string;
  status: MoveAgentDocumentStatus;
  title?: string;
}

export interface CreateAgentFolderResult {
  /** False when a folder with the same name already existed under the same parent. */
  created: boolean;
  folder: AgentDocument;
}

export interface UpsertDocumentParams {
  agentId: string;
  content: string;
  createdAt?: Date;
  filename: string;
  loadPosition?: DocumentLoadPosition;
  loadRules?: DocumentLoadRules;
  metadata?: Record<string, any>;
  policy?: AgentDocumentPolicy;
  policyLoad?: PolicyLoad;
  /**
   * Who asked for the write. Defaults to `user` (the upsert API); templates,
   * onboarding and clones pass `system` to skip the per-document character limit.
   */
  source?: DocumentWriteSource;
  templateId?: string;
  updatedAt?: Date;
}

export interface CreateAgentDocumentOptions {
  /** The agent, when it wrote the document itself rather than a user in its document tree. */
  createdByAgentId?: string;
  hintIsSkill?: boolean;
  parentId?: string;
  /** Defaults to `agent`: these entry points are the agent document tools. */
  source?: DocumentWriteSource;
}
