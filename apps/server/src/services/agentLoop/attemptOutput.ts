import type { ChatStreamPayload, OnFinishData } from '@lobechat/model-runtime';
import type { ChatMessageError, MessageContentPart, ModelReasoning } from '@lobechat/types';
import { serializePartsForStorage } from '@lobechat/utils';

import type { LobeChatDatabase } from '@/database/type';
import type { StreamModelRequest } from '@/server/modules/AgentLoop/proto/loop_pb';

import { getFileProxyUrl } from '../file';
import { records } from './execution';

/**
 * What an attempt produced beyond the plain text the worker carries. The host
 * keeps it next to the attempt and reads it back when it writes the message, so
 * a new owner of the turn still finds it.
 */
export interface AttemptOutput {
  /** The ordered parts of an answer that holds pictures, as messages store them. */
  content?: string;
  error?: ChatMessageError;
  /** Without `content` when it is the text the worker already has. */
  reasoning?: ModelReasoning;
}

export const outputId = (attemptId: string) => 'output:' + attemptId;

export async function readOutput(db: LobeChatDatabase, turnId: string, attemptId: string) {
  return (await records(db, turnId).get<AttemptOutput>('context', outputId(attemptId)))?.data;
}

/** Text and pictures in the order the provider sent them. */
export class OutputParts {
  private readonly parts: MessageContentPart[] = [];
  private readonly uploads: Promise<string>[] = [];

  get hasImages() {
    return this.uploads.length > 0;
  }

  image(upload: Promise<string>) {
    const index = this.parts.push({ image: '', type: 'image' }) - 1;
    const saved = upload.then((fileId) => {
      // Neither the data URI nor a signed address may be stored.
      this.parts[index] = { image: getFileProxyUrl(fileId), type: 'image' };
      return fileId;
    });
    // Await the ordered set at completion. A fast rejection during the stream
    // must not become an unhandled promise.
    saved.catch(() => undefined);
    this.uploads.push(saved);
  }

  text(text: string) {
    const last = this.parts.at(-1);
    if (last?.type === 'text') last.text += text;
    else this.parts.push({ text, type: 'text' });
  }

  async fileIds() {
    return [...new Set(await Promise.all(this.uploads))];
  }

  serialize() {
    return serializePartsForStorage(this.parts);
  }
}

/** The reasoning a message stores, minus the text the worker returns itself. */
export function storedReasoning(
  thoughts: OutputParts,
  reasoning: OnFinishData['reasoning'],
): ModelReasoning | undefined {
  if (thoughts.hasImages) return { content: thoughts.serialize(), isMultimodal: true };
  if (!reasoning?.responseItems?.length) return;
  const { responseItems, signature } = reasoning;
  return { responseItems, ...(signature && { signature }) };
}

/**
 * Give the steps of this turn their complete reasoning items back. The worker
 * only carries one signature, but a provider that split its reasoning expects
 * every item again.
 */
export async function restoreReasoningItems(
  db: LobeChatDatabase,
  turnId: string,
  input: Pick<StreamModelRequest, 'messages' | 'systemRole'>,
  payload: ChatStreamPayload,
) {
  const offset = payload.messages.length - input.messages.length;
  const steps = input.messages.flatMap(({ id }, index) => {
    const message = payload.messages[offset + index];
    // Reasoning is present only where this route may see it.
    return id && message?.role === 'assistant' && message.reasoning
      ? [{ id: outputId(id), reasoning: message.reasoning }]
      : [];
  });
  if (!steps.length) return;
  const stored = await records(db, turnId).list<AttemptOutput>(
    'context',
    steps.map(({ id }) => id),
  );
  const outputs = new Map(stored.map(({ data, id }) => [id, data]));
  for (const { id, reasoning } of steps) {
    const items = outputs.get(id)?.reasoning?.responseItems;
    if (items) reasoning.responseItems = items;
  }
}
