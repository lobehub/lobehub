import { matchDocumentRef } from '@lobechat/builtin-tool-agent-documents';
import type { MissingDocumentReason } from '@lobechat/builtin-tool-agent-documents/executionRuntime';

import type { AgentDocumentModel } from '@/database/models/agentDocuments';

import { AgentDocumentVfsError } from '../agentDocumentVfs/errors';

export const parentNotFoundMessage = (parentRef: string) =>
  `Parent not found: ${parentRef}. Find the folder or document with listDocuments and pass its documentId, or leave parentId out for the root.`;

/**
 * Why this agent has no document for `ref`, from its own documents alone: it was deleted, or the
 * reference is a miscopied id or a title. Anything else stays unexplained — in particular a
 * document of another agent, whose existence is not this agent's to know.
 */
export const explainMissingDocument = async (
  model: Pick<AgentDocumentModel, 'listBindingStatesByRefs' | 'listByAgent'>,
  agentId: string,
  ref: string,
): Promise<MissingDocumentReason | undefined> => {
  const bindings = await model.listBindingStatesByRefs(agentId, [ref]);
  if (bindings.length > 0)
    return bindings.every(({ deletedAt }) => deletedAt) ? { kind: 'deleted' } : undefined;

  const documents = matchDocumentRef(ref, await model.listByAgent(agentId));
  if (documents.length === 0) return undefined;

  return { documents: documents.map(({ id, title }) => ({ id, title })), kind: 'similar' };
};

interface ParentResolver {
  resolveParent: (agentId: string, parentRef: string) => Promise<{ documentId: string }>;
}

/**
 * The parent for a new document, or the root when the requested one cannot hold it. The document
 * is worth more than its place: refusing makes the model write the whole text again, while moving
 * a saved document is one short call.
 */
export const resolveParentOrRoot = async (
  service: ParentResolver,
  agentId: string,
  parentRef?: string,
): Promise<{ parentId?: string; problem?: string }> => {
  if (!parentRef) return {};

  try {
    return { parentId: (await service.resolveParent(agentId, parentRef)).documentId };
  } catch (error) {
    if (error instanceof AgentDocumentVfsError) return { problem: error.message };
    throw error;
  }
};
