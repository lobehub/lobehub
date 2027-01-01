import { randomUUID } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { createLambdaClient } from '../src/api/client';
import { sendToConversation } from '../src/commands/topic/send';
import { checkLoopback, required } from './fixtures/agent-runtime-env';

/**
 * Run only against a disposable local deployment with a text-only model fixture.
 * Build the CLI and configure the dedicated E2E home, LOBEHUB_SERVER and
 * LOBEHUB_E2E_ALLOW_WRITES=1. In AGENT_RUNTIME_TEST_WORKSPACE_ID use three short-lived
 * test JWTs (owner LOBEHUB_JWT, AGENT_RUNTIME_TEST_MEMBER_JWT, AGENT_RUNTIME_TEST_VIEWER_JWT).
 * AGENT_RUNTIME_TEST_WORKSPACE_AGENT_ID names a shared agent whose owner can configure
 * the harness. Its default and the owner's Lab preference are restored.
 * The test leaves its topics in the fixture for inspection.
 */
describe.skipIf(!process.env.AGENT_RUNTIME_TEST_WORKSPACE_ID)('Shared harness binding', () => {
  it('persists an irreversible topic choice across Lab changes, members and retries', async () => {
    const serverUrl = required('LOBEHUB_SERVER');
    checkLoopback(serverUrl);
    const workspaceId = required('AGENT_RUNTIME_TEST_WORKSPACE_ID');
    const agentId = required('AGENT_RUNTIME_TEST_WORKSPACE_AGENT_ID');
    const actor = (key: string) =>
      createLambdaClient({ serverUrl, token: required(key), tokenType: 'jwt' }, workspaceId);
    const owner = actor('LOBEHUB_JWT');
    const member = actor('AGENT_RUNTIME_TEST_MEMBER_JWT');
    const viewer = actor('AGENT_RUNTIME_TEST_VIEWER_JWT');
    const checkContext = async (
      operationId: string,
      caller: string,
      scope: 'owner' | 'workspace' | 'denied',
    ) => {
      const read = (kind: string) =>
        fetch(
          new URL(
            '/api/agent-runtime/v1/' + kind + '/' + encodeURIComponent(operationId),
            serverUrl,
          ),
          {
            headers: { 'Oidc-Auth': required(caller), 'X-Workspace-Id': workspaceId },
            redirect: 'error',
            signal: AbortSignal.timeout(10_000),
          },
        );
      const [view, context] = await Promise.all([read('views'), read('context')]);
      expect(context.status).toBe(scope === 'owner' ? 200 : 403);
      expect(view.status).toBe(scope === 'denied' ? 403 : 200);
      const data = await view.json();
      const summary = await context.json();
      if (scope === 'owner') {
        expect(data.scope).toBe('owner');
        expect(data.context?.llmCallId).toBeTruthy();
        expect(summary.last?.llmCallId).toEqual(data.context?.llmCallId);
      } else {
        if (scope === 'workspace') expect(data.scope).toBe('workspace');
        expect(data).not.toHaveProperty('context');
        expect(data).not.toHaveProperty('llmCallId');
        expect(summary).not.toHaveProperty('last');
      }
    };
    const users = await Promise.all(
      [owner, member, viewer].map(async (client) => {
        expect((await client.auth.getScope.query()).workspaceId).toBe(workspaceId);
        const state = await client.user.getUserState.query();
        expect(state.userId).toBeTruthy();
        return state;
      }),
    );
    expect(new Set(users.map((user) => user.userId)).size).toBe(3);
    expect(users[1].preference?.lab?.showHarnessSettings).not.toBe(true);
    const original = users[0].preference;
    const agent = await owner.agent.getAgentConfigById.query({ agentId });
    const originalHarness = agent?.chatConfig?.newTopicHarness;
    expect(['legacy', 'go-v1']).toContain(originalHarness);
    const lab = (showHarnessSettings: boolean) =>
      owner.user.updatePreference.mutate({
        ...original,
        lab: { ...original?.lab, showHarnessSettings },
      });
    const setHarness = (newTopicHarness: 'legacy' | 'go-v1', client = owner) =>
      client.agent.updateAgentConfig.mutate({
        agentId,
        value: { chatConfig: { newTopicHarness } },
      });
    const harness = async (id: string) =>
      (await member.topic.getTopicDetail.query({ id }))?.metadata?.harness ?? 'legacy';
    const upgrade = (id: string, client = owner) =>
      client.topic.updateTopicMetadata.mutate({ id, metadata: { harness: 'go-v1' } });
    const marker = 'GOTEST' + randomUUID();
    const verifyTurn = async (id: string, operationId: string | undefined, prompt: string) => {
      expect(operationId).toMatch(/^op_\d{13}_.+_go_[\da-f]{32}$/);
      await vi.waitFor(
        async () => {
          const topic = await member.topic.getTopicDetail.query({ id });
          expect(topic?.metadata?.lastSettledOperationId).toBe(operationId);
        },
        { interval: 300, timeout: 20_000 },
      );
      const messages = await owner.message.listAll.query({ topicId: id });
      expect(messages.map((row) => row.role).sort()).toEqual(['assistant', 'user']);
      expect(messages.find((row) => row.role === 'user')?.content).toBe(prompt);
      const answer = messages.find((row) => row.role === 'assistant');
      expect(answer?.content).toBeTruthy();
      expect(answer?.error).toBeFalsy();
    };
    try {
      await lab(true);
      await setHarness('legacy');
      const a = await owner.topic.createTopic.mutate({ agentId, title: marker + '-upgrade' });
      const b = await owner.topic.createTopic.mutate({ agentId, title: marker + '-unchanged' });
      await setHarness('go-v1');
      expect(await harness(a)).toBe('legacy');
      await Promise.all([upgrade(a), upgrade(a)]);
      await lab(false);
      const c = await member.topic.createTopic.mutate({ agentId, title: marker + '-inherited' });
      expect(await harness(c)).toBe('go-v1');
      expect(await viewer.topic.getTopicDetail.query({ id: b })).toMatchObject({ id: b });
      await expect(upgrade(b, viewer)).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
      await expect(setHarness('legacy', viewer)).rejects.toMatchObject({
        data: { code: 'FORBIDDEN' },
      });
      expect(await harness(b)).toBe('legacy');
      for (const invalid of ['legacy', null]) {
        await expect(
          owner.topic.updateTopicMetadata.mutate({
            id: a,
            metadata: { harness: invalid as never },
          }),
        ).rejects.toMatchObject({ data: { code: 'BAD_REQUEST' } });
      }
      await owner.topic.updateTopicMetadata.mutate({ id: a, metadata: {} });
      await owner.topic.updateTopic.mutate({ id: a, value: { title: marker + '-renamed' } });
      expect(await harness(a)).toBe('go-v1');
      const common = {
        agentId,
        trigger: 'cli',
        userInterventionConfig: { approvalMode: 'headless' },
      } as const;
      await expect(
        member.aiAgent.execAgent.mutate({
          ...common,
          appContext: { topicId: c },
          prompt: marker + '-unsupported',
        }),
      ).rejects.toMatchObject({ data: { code: 'PRECONDITION_FAILED' } });
      expect(await owner.message.listAll.query({ topicId: c })).toHaveLength(0);

      for (const topicId of [a, c]) {
        const content = marker + '-' + topicId;
        const run = await sendToConversation(member, { topicId, content });
        await verifyTurn(topicId, run.operationId, content);
      }
      const request = {
        ...common,
        clientCapabilities: ['go-v1'],
        commandId: randomUUID(),
        prompt: marker + '-retry',
      };
      const send = () => member.aiAgent.execAgent.mutate(request);
      const [first, second] = await Promise.all([send(), send()]);
      const admission = { engine: 'go-v1', operationId: first.operationId, topicId: first.topicId };
      expect(second).toMatchObject(admission);
      expect(first.topicId).toBeTruthy();
      await verifyTurn(first.topicId!, first.operationId, request.prompt);
      expect(await send()).toMatchObject(admission);
      expect(await owner.message.listAll.query({ topicId: first.topicId! })).toHaveLength(2);

      // A setting that affects only the next topic cannot invalidate a turn
      // between admission and model dispatch. Change both settings immediately.
      const prompt = marker + '-settings';
      const turn = await owner.aiAgent.execAgent.mutate({
        ...request,
        commandId: randomUUID(),
        prompt,
      });
      expect(turn.engine).toBe('go-v1');
      await lab(true);
      await setHarness('legacy');
      await lab(false);
      await verifyTurn(turn.topicId!, turn.operationId, prompt);
      // An agent owner is not the owner of a member's model request.
      await Promise.all([
        checkContext(turn.operationId, 'LOBEHUB_JWT', 'owner'),
        checkContext(turn.operationId, 'AGENT_RUNTIME_TEST_MEMBER_JWT', 'workspace'),
        checkContext(turn.operationId, 'AGENT_RUNTIME_TEST_VIEWER_JWT', 'denied'),
        checkContext(first.operationId, 'LOBEHUB_JWT', 'workspace'),
        checkContext(first.operationId, 'AGENT_RUNTIME_TEST_MEMBER_JWT', 'owner'),
        checkContext(first.operationId, 'AGENT_RUNTIME_TEST_VIEWER_JWT', 'denied'),
      ]);
      expect(await harness(turn.topicId!)).toBe('go-v1');
      expect(await harness(c)).toBe('go-v1');
      expect(await harness(a)).toBe('go-v1');
      expect(await harness(b)).toBe('legacy');
      const next = await owner.topic.createTopic.mutate({ agentId, title: marker + '-restored' });
      expect(await harness(next)).toBe('legacy');
    } finally {
      try {
        await setHarness(originalHarness!);
      } finally {
        await lab(original?.lab?.showHarnessSettings ?? false);
      }
    }
  }, 90_000);
});
