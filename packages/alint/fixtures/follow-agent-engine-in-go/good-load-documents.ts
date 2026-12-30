// @ts-nocheck — alint calibration fixture, not production code.
import { AgentDocumentModel } from '@/database/models/agentDocument';

/** The documents of the agent, loaded once for the run. */
export const loadAgentDocuments = async (ctx, agentId: string) => {
  const model = new AgentDocumentModel(ctx.db, ctx.userId, ctx.workspaceId);
  const [documents, canRead] = await Promise.all([
    model.findByAgent(agentId, { includeArchived: false }),
    model.listReadableIds(agentId),
  ]);

  return documents.filter(({ id }) => canRead.includes(id));
};
