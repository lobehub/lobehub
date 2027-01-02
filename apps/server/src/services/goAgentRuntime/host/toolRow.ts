import type { MessageModel } from '@/database/models/message';

import { childAnchorId } from './operation';

type CreateMessage = Parameters<MessageModel['create']>[0];
type ToolMessageUpdate = Parameters<MessageModel['updateToolMessage']>[1];

/**
 * A tool row a group action adds below its own row for one of its members, with
 * the same call but its own `toolCallId`. Go writes it.
 */
export interface MemberAnchor {
  agentId?: string;
  /** The turn whose end fills this row. */
  childTurnId?: string;
  content?: string;
  error?: unknown;
  id: string;
  metadata?: unknown;
  /** The member did not start, so nothing else will fill this row. */
  settled?: boolean;
  state?: Record<string, unknown>;
  toolCallId: string;
}

/** What the call wants stored on its own row, besides the result. */
export interface ToolRowChanges {
  anchors: MemberAnchor[];
  /** Set when the call itself waits for one child. */
  childTurnId?: string;
  metadata?: Record<string, unknown>;
  state?: Record<string, unknown>;
}

/**
 * The message model a tool runs with. Go owns the tool rows of a turn, so
 * writes to the call's own row and to the anchors below it are kept for the
 * reply. What others have to read before that is stored at once as well.
 * Everything else, reads included, reaches the database.
 */
export function captureToolRow(model: MessageModel, dispatchId: string, toolMessageId: string) {
  const changes: ToolRowChanges = { anchors: [] };
  const anchor = (id: string) => changes.anchors.find((item) => item.id === id);
  const done = { applied: true, success: true } as Awaited<
    ReturnType<MessageModel['updateToolMessage']>
  >;

  const captured: Partial<MessageModel> = {
    create: (async (params: CreateMessage) => {
      const id = childAnchorId(dispatchId, params.tool_call_id!);
      changes.anchors.push({
        agentId: params.agentId ?? undefined,
        id,
        metadata: params.metadata,
        state: params.pluginState,
        toolCallId: params.tool_call_id!,
      });
      return { id };
    }) as unknown as MessageModel['create'],
    deleteMessage: (async (id: string) => {
      changes.anchors = changes.anchors.filter((item) => item.id !== id);
    }) as unknown as MessageModel['deleteMessage'],
    updateMetadata: (async (id: string, metadata: Record<string, unknown>) => {
      if (id !== toolMessageId) return model.updateMetadata(id, metadata);
      changes.metadata = { ...changes.metadata, ...metadata };
      // Tells the members, who read the row as they start, that it is theirs.
      await model.updateMetadata(id, metadata);
    }) as MessageModel['updateMetadata'],
    updatePluginState: (async (id: string, state: Record<string, unknown>) => {
      const row = anchor(id);
      if (row) row.state = { ...row.state, ...state };
      else if (id === toolMessageId) {
        changes.state = { ...changes.state, ...state };
        // The next background call counts the running ones by this flag, and it
        // has to be there before the child can finish. A member of a group reads
        // the row as soon as it starts, and has to see that it still waits.
        if (state.background === true || state.status === 'pending')
          await model.updatePluginState(id, state);
      } else await model.updatePluginState(id, state);
    }) as MessageModel['updatePluginState'],
    updateToolMessage: (async (id: string, value: ToolMessageUpdate) => {
      const row = anchor(id);
      if (row)
        Object.assign(row, {
          content: value.content,
          error: value.pluginError ?? undefined,
          settled: true,
          state: value.replacePluginState
            ? value.pluginState
            : { ...row.state, ...value.pluginState },
        });
      else if (id === toolMessageId)
        // A single member that fails takes the row of the call itself.
        changes.state = { ...changes.state, ...value.pluginState };
      else return model.updateToolMessage(id, value);
      return done;
    }) as MessageModel['updateToolMessage'],
  };

  return { changes, messages: Object.assign(Object.create(model) as MessageModel, captured) };
}
