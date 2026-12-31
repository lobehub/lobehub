// @vitest-environment node
import { Code, ConnectError } from '@connectrpc/connect';
import type { ContextReplaySnapshot } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messages } from '@/database/schemas';
import { ServerBlobStore } from '@/server/modules/AgentRuntime/adapters/ServerBlobStore';
import * as replay from '@/server/services/contextReplay';
import * as legacy from '@/server/services/contextReplay/legacySources';
import { redisService } from '@/server/services/redis';
import { ToolExecutionService } from '@/server/services/toolExecution';
import { drainAfterTasks } from '@/server/utils/requestScope';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import * as client from '../turn/client';
import {
  clean,
  deployment,
  executeResult,
  ids,
  parse,
  request,
  scope,
  seed,
  services,
} from './host.testHelper';
import { toolRunFacts } from './runtime';
import { SealError } from './seal';
import { type HostServices, ToolHost } from './toolHost';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();

beforeEach(() => seed(db));
afterEach(async () => {
  await drainAfterTasks();
  vi.restoreAllMocks();
});
afterAll(() => clean(db));

const codeOf = async (stream: AsyncIterable<unknown>) => {
  try {
    for await (const _event of stream);
  } catch (error) {
    return error instanceof ConnectError ? error.code : error;
  }
};
const never = new AbortController().signal;

describe('calls Go makes for itself', () => {
  const internal = (apiName: string, args: object, enabled: string[] = []) =>
    request(toolRunFacts({ operationToolSet: { enabledToolIds: enabled } as never }), {
      apiName,
      argumentsJson: JSON.stringify(args),
      internal: true,
    });

  it('archives a long device result where the model can read it', async () => {
    const content = 'line\n'.repeat(20_000);
    const args = { apiName: 'runCommand', content, identifier: 'lobe-local-system' };
    const host = new ToolHost(services(db));
    const archived = await executeResult(
      host,
      await internal('archive_tool_result', args, ['lobe-agent-documents']),
    );
    expect(archived.content.length).toBeLessThan(content.length);
    expect(archived.content).toMatch(/Agent Document ID: \S+/);
    const cut = await executeResult(
      new ToolHost(services(db)),
      await internal('archive_tool_result', args),
    );
    expect(cut.content.length).toBeLessThan(content.length);
    expect(cut.content).not.toContain('Agent Document ID');
  });

  it('stores an image once, for the user of the turn', async () => {
    const upload = vi
      .spyOn(ServerBlobStore.prototype, 'persistBase64')
      .mockResolvedValue({ fileId: 'file', url: 'https://files.example/a.png' } as never);
    const host = new ToolHost(services(db));
    const message = await internal('save_generated_image', { data: 'QUJD', mimeType: 'image/png' });
    const [first] = [await executeResult(host, message), await executeResult(host, message)];
    expect(parse(first.stateJson)).toEqual({ fileId: 'file', url: 'https://files.example/a.png' });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0]).toBe('QUJD');
  });

  it('checks the sources of the context again every time', async () => {
    const check = vi.spyOn(replay, 'revokedContextSources');
    check.mockResolvedValueOnce([]).mockResolvedValueOnce(['doc']);
    const shareVisitor = { agentId: ids.agent, shareId: 'share', visitorUserId: 'visitor' };
    const host = new ToolHost(services(db));
    const message = await request(
      toolRunFacts({ principal: { actor: { shareVisitor } } } as never),
      {
        apiName: 'check_context_sources',
        argumentsJson: JSON.stringify({ ids: ['doc', 'file'] }),
        internal: true,
        scope: { ...scope, visitor: { shareId: 'share', userId: 'visitor' } },
      },
    );
    const states = [await executeResult(host, message), await executeResult(host, message)].map(
      ({ stateJson }) => parse(stateJson),
    );
    expect(states).toEqual([{ revoked: [] }, { revoked: ['doc'] }]);
    expect(check).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentId: ids.agent,
        shareVisitor,
        topicId: ids.topic,
        userId: ids.user,
      }),
      ['doc', 'file'],
    );

    // Without an answer nothing may be sent to a model.
    check.mockRejectedValueOnce(new Error('database'));
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
  });

  it('says which revoked sources were deleted, each time anew', async () => {
    const find = vi.spyOn(replay, 'deletedContextSources');
    const lost = ['knowledgeBase:gone', 'knowledgeBase:closed'];
    find.mockResolvedValueOnce([]).mockResolvedValueOnce(['knowledgeBase:gone']);
    const host = new ToolHost(services(db));
    const message = await internal('find_deleted_sources', { ids: lost });
    const states = [await executeResult(host, message), await executeResult(host, message)].map(
      ({ stateJson }) => parse(stateJson),
    );
    expect(states).toEqual([{ deleted: [] }, { deleted: ['knowledgeBase:gone'] }]);
    expect(find).toHaveBeenLastCalledWith(expect.anything(), lost);

    // Without an answer nothing may be sent to a model.
    find.mockRejectedValueOnce(new Error('database'));
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
  });

  it('says which documents of the agent a tool named, each time anew', async () => {
    const find = vi.spyOn(replay, 'heldAgentDocuments');
    const held = { docs_plan: ['binding', 'other'] };
    find.mockResolvedValueOnce({}).mockResolvedValueOnce(held);
    const host = new ToolHost(services(db));
    const message = await internal('find_held_documents', { ids: ['docs_plan', 'docs_none'] });
    const states = [await executeResult(host, message), await executeResult(host, message)].map(
      ({ stateJson }) => parse(stateJson),
    );
    expect(states).toEqual([{ held: {} }, { held }]);
    expect(find).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: ids.agent, topicId: ids.topic, userId: ids.user }),
      ['docs_plan', 'docs_none'],
    );

    // Without an answer nothing may be sent to a model.
    find.mockRejectedValueOnce(new Error('database'));
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
  });

  it('says which documents of old snapshots no request can have shown', async () => {
    const snapshot = (invocationId: string, ...sourceIds: string[]) =>
      ({ changes: [], invocationId, sourceIds }) as unknown as ContextReplaySnapshot;
    // One in each store.
    const ofGo = snapshot('answer_go', 'project:p', 'document:a', 'document:b');
    const before = snapshot('answer_before', 'document:b', 'document:c');
    const getView = vi.fn(async () => ({
      remainingSnapshotIds: [],
      snapshots: [{ assistantMessageId: 'answer_go', snapshotJson: JSON.stringify(ofGo) }],
    }));
    vi.spyOn(client, 'turnClient').mockReturnValue({ getView } as never);
    vi.spyOn(redisService.contextReplay, 'getMany').mockResolvedValue({
      snapshots: { answer_before: before },
      storeFailed: false,
    });
    const narrow = vi.spyOn(legacy, 'narrowLegacyDocumentSources');
    narrow.mockImplementationOnce(async (_, given) => given);
    narrow.mockResolvedValueOnce({
      answer_before: snapshot('answer_before', 'document:c'),
      answer_go: snapshot('answer_go', 'project:p'),
    });
    const host = new ToolHost(services(db));
    const message = await internal('find_unused_document_sources', {
      ids: ['answer_go', 'answer_before'],
    });
    const states = [await executeResult(host, message), await executeResult(host, message)].map(
      ({ stateJson }) => parse(stateJson),
    );
    expect(states).toEqual([{}, { unused: ['document:a', 'document:b'] }]);
    expect(narrow).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: ids.agent, topicId: ids.topic, userId: ids.user }),
      { answer_before: before, answer_go: ofGo },
      { replace: expect.any(Function) },
    );

    // Without an answer nothing may be sent to a model.
    narrow.mockRejectedValueOnce(new Error('database'));
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
  });

  it('merges the changes of a batch each time, and says when it never can', async () => {
    const mergeMaterials = vi
      .fn<NonNullable<HostServices['mergeMaterials']>>()
      .mockRejectedValueOnce(new Error('database'))
      .mockResolvedValue({ toolRun: 'merged' });
    const host = new ToolHost(services(db, { mergeMaterials }));
    const patches = [{ input: { a: 1 } }, { toolRun: 'b' }];
    const message = await internal('refresh_materials', { patches });
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
    const { stateJson, success } = await executeResult(host, message);
    expect({ state: parse(stateJson), success }).toEqual({
      state: { materialsPatch: { toolRun: 'merged' } },
      success: true,
    });
    expect(mergeMaterials).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: expect.objectContaining({ id: ids.turn }), patches }),
      deployment,
    );

    // Asking again would not help here, so the engine goes on without it.
    mergeMaterials.mockRejectedValueOnce(new SealError('of another turn'));
    expect(await codeOf(host.execute(message, never))).toBe(Code.InvalidArgument);
    const wrong = await internal('refresh_materials', { patches: 'none' });
    expect(await codeOf(host.execute(wrong, never))).toBe(Code.InvalidArgument);
  });

  it('says where the user looks now', async () => {
    const scope = { agentId: ids.agent, topicId: ids.topic, userId: ids.user };
    const row = (id: string, role: string, second: number, more = {}) => ({
      ...scope,
      content: id,
      createdAt: new Date(Date.now() + second * 1000),
      id,
      role,
      ...more,
    });
    await db.insert(messages).values([
      row('question', 'user', 1, {
        metadata: { activeBranchIndex: 0 },
        parentId: ids.assistant,
      }),
      row('shown', 'assistant', 2, { parentId: 'question' }),
      row('hidden', 'assistant', 3, { parentId: 'question' }),
    ]);
    const host = new ToolHost(services(db));
    const ask = await internal('anchor_user_message', {});
    const where = async () => parse((await executeResult(host, ask)).stateJson);
    expect(await where()).toEqual({ parentId: 'shown' });
    // The same call is never answered from before.
    await db
      .update(messages)
      .set({ metadata: { activeBranchIndex: 1 } })
      .where(eq(messages.id, 'question'));
    expect(await where()).toEqual({ parentId: 'hidden' });
  });

  it('looks again each time, and says when it never can', async () => {
    const sandbox = { snapshot: { takenAt: 'now' }, variables: { sandbox_uploaded_files: '' } };
    const lookAgain = vi
      .fn<NonNullable<HostServices['lookAgain']>>()
      .mockRejectedValueOnce(new Error('database'))
      .mockResolvedValueOnce({ sandbox: { variables: {} } })
      .mockResolvedValue(undefined);
    const host = new ToolHost(services(db, { lookAgain }));
    const look = {
      enabledToolIds: ['lobe-cloud-sandbox'],
      messages: [{ createdAt: 1, id: 'question', role: 'user' }],
      sandbox,
      visibleMessageIds: ['question'],
    };
    const message = await internal('look_again', look);
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
    const states = [await executeResult(host, message), await executeResult(host, message)].map(
      ({ stateJson }) => parse(stateJson),
    );
    expect(states).toEqual([{ materialsPatch: { sandbox: { variables: {} } } }, {}]);
    expect(lookAgain).toHaveBeenLastCalledWith(
      expect.objectContaining({ look, operation: expect.objectContaining({ id: ids.turn }) }),
      deployment,
    );

    const wrong = await internal('look_again', { ...look, messages: 'none' });
    expect(await codeOf(host.execute(wrong, never))).toBe(Code.InvalidArgument);
    const without = new ToolHost(services(db));
    expect(await codeOf(without.execute(message, never))).toBe(Code.InvalidArgument);
  });

  it('fails an unknown one', async () => {
    const host = new ToolHost(services(db));
    expect(await executeResult(host, await internal('drop_everything', {}))).toMatchObject({
      success: false,
    });
  });

  it('does not give them to the model', async () => {
    const tool = vi
      .spyOn(ToolExecutionService.prototype, 'executeTool')
      .mockResolvedValue({ content: 'done', state: { value: 1 }, success: true } as never);
    const host = new ToolHost(services(db));
    // A connector may have any name, and tools of any name.
    for (const apiName of ['archive_tool_result', 'sign_device_run'])
      expect(
        await executeResult(
          host,
          await request(undefined, {
            apiName,
            dispatchId: apiName,
            identifier: 'lobehub-internal',
          }),
        ),
      ).toMatchObject({ content: 'done' });
    expect(tool).toHaveBeenCalledTimes(2);
  });
});
