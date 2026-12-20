// @vitest-environment node
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { computeAgentMailSignature } from '@lobechat/agent-address-mail';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  agentAccounts,
  agentInboxMessages,
  agentMails,
  agents,
  signals,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import type * as AgentIdentityProviders from '../providers';

/**
 * End-to-end evidence run for the inbound edge.
 *
 * Drives the **real Hono route** (`POST /api/agent/accounts/webhooks/:provider`)
 * through `app.request(...)`: real raw-body handling, the real provider-signature
 * verification path inside `AgentAccountService`, the real Drizzle model on
 * PGlite (so the `agent_inbox_messages` row is a real row), and the real waker.
 *
 * Only two things are faked, and both are named:
 *  - the Agent Mail **SaaS** behind provisioning (a loopback server, because the
 *    lobe.id tenant key is an operations prerequisite this environment lacks);
 *  - `AiAgentService`, whose `execAgent` would otherwise call an LLM. The waker
 *    itself is real — the fake records the call the waker makes, which is what
 *    proves the wake is stamped `trigger: inbox` on the account's owner.
 */

const holder = vi.hoisted(() => ({ db: undefined as unknown as LobeChatDatabase }));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => holder.db,
}));

const agentCalls = vi.hoisted(() => [] as Array<{ execAgent: any; userId: string }>);
const execAgentFailure = vi.hoisted(() => ({ next: undefined as Error | undefined }));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    private readonly db: any;
    private readonly userId: string;
    constructor(db: unknown, userId: string) {
      this.db = db;
      this.userId = userId;
    }
    async execAgent(params: any) {
      agentCalls.push({ execAgent: params, userId: this.userId });
      if (execAgentFailure.next) {
        const error = execAgentFailure.next;
        execAgentFailure.next = undefined;
        throw error;
      }
      // A real run starts in a real topic; the inbox remembers it by foreign key.
      const topicId = params.appContext?.topicId ?? `tpc_inbox_${agentCalls.length}`;
      const { topics } = await import('@/database/schemas');
      await this.db
        .insert(topics)
        .values({ id: topicId, userId: this.userId })
        .onConflictDoNothing();
      return {
        agentId: 'agent-inbound-chain',
        assistantMessageId: 'msg_assistant_inbox',
        autoStarted: true,
        createdAt: new Date().toISOString(),
        operationId: 'op_inbox_1',
        topicId,
      };
    }
  },
}));

let mockBaseUrl = '';
/** Raw RFC822 source the loopback serves; `undefined` uses the default message. */
let rawOverride: string | undefined;

// One claim store per test, shared by every request inside it — the same shape
// as the deployment's process-wide store, without leaking ids between tests.
const claims = vi.hoisted(() => ({ store: undefined as any }));

// The route's factory builds its registry from deployment env, which this
// environment has not configured. Point `createDefaultAgentAccountRegistry` at
// a fixture Agent Mail provider so the route resolves `agent-mail`; signature
// verification still uses the account's own stored secret, so nothing here
// weakens the trust path.
vi.mock('../providers', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentIdentityProviders>();
  return {
    ...actual,
    createDefaultAgentAccountRegistry: () =>
      actual.createAgentAccountRegistry({
        agentMail: { apiBaseUrl: mockBaseUrl, apiKey: 'am_route_test', dedupeStore: claims.store },
      }),
  };
});

const { default: agentApp } = await import('@/server/router-hono/agent');

const serverDB: LobeChatDatabase = await getTestDB();
holder.db = serverDB;

const userId = 'agent-inbound-chain-user';
const agentId = 'agent-inbound-chain';
const WEBHOOK_SECRET = 'whsec_inbound_chain';

const inboundBody = (overrides: { address?: string; messageId?: string; eventId?: string } = {}) =>
  JSON.stringify({
    createdAt: '2026-10-02T12:00:00.000Z',
    data: {
      inbox: {
        address: overrides.address ?? 'toby-agent@lobe.id',
        clientId: 'cli_chain',
        id: 'inb_chain',
      },
      message: { id: overrides.messageId ?? 'msg_in_chain' },
    },
    id: overrides.eventId ?? 'evt_chain_1',
    type: 'message.received',
  });

const mailDetail = (text: string, id = 'msg_in_chain') => ({
  attachments: [],
  bcc: [],
  cc: [],
  codes: [],
  direction: 'inbound' as const,
  envelope: { from: 'login@service.com', to: 'toby-agent@lobe.id' },
  error: null,
  from: { address: 'login@service.com', name: 'Service' },
  html: null,
  id,
  inboxId: 'inb_chain',
  inReplyTo: null,
  links: [],
  messageId: '<m-chain@example.com>',
  read: false,
  receivedAt: '2026-10-02T12:00:00.000Z',
  references: [],
  replyTo: [],
  size: 64,
  snippet: null,
  status: 'received',
  subject: 'Your verification code',
  text,
  to: [{ address: 'toby-agent@lobe.id' }],
});

let mockServer: ReturnType<typeof createServer>;
let accountId = '';

beforeAll(async () => {
  vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 9).toString('base64'));

  mockServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const method = req.method ?? 'GET';
      const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };

      if (method === 'POST' && pathname === '/v1/inboxes')
        return json(200, { address: 'toby-agent@lobe.id', clientId: 'cli_chain', id: 'inb_chain' });
      if (method === 'POST' && pathname === '/v1/webhooks')
        return json(200, { id: 'wh_chain', secret: WEBHOOK_SECRET, url: 'http://127.0.0.1/hook' });
      const messageMatch = /^\/v1\/messages\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && messageMatch)
        return json(
          200,
          mailDetail(
            'Your verification code is 839201. It expires in 10 minutes.',
            messageMatch[1],
          ),
        );
      if (method === 'GET' && /^\/v1\/messages\/[^/]+\/raw$/.test(pathname)) {
        res.writeHead(200, { 'content-type': 'message/rfc822' });
        return res.end(
          rawOverride ??
            'From: login@service.com\r\nSubject: Your verification code\r\n\r\nx',
        );
      }
      return json(404, { error: { message: `unexpected ${method} ${pathname}` } });
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  mockBaseUrl = `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    mockServer.close((error) => (error ? reject(error) : resolve())),
  );
  vi.unstubAllEnvs();
});

beforeEach(async () => {
  agentCalls.length = 0;
  rawOverride = undefined;
  const { createInMemoryLinqWebhookDedupeStore } = await import('@lobechat/agent-address-linq');
  claims.store = createInMemoryLinqWebhookDedupeStore();
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({ id: agentId, userId });

  // Provision a real mail account over the loopback Agent Mail.
  const { AgentAccountService } = await import('../index');
  const { createAgentMailProvider } = await import('../providers/agentMail');
  const { AgentAccountProviderRegistry } = await import('../registry');
  const { KeyVaultsGateKeeper } = await import('@/server/modules/KeyVaultsEncrypt');

  const registry = new AgentAccountProviderRegistry().register(
    createAgentMailProvider({
      apiBaseUrl: mockBaseUrl,
      apiKey: 'am_route_test',
      webhookUrl: 'http://127.0.0.1/hook',
    }),
  );
  const service = new AgentAccountService(serverDB, userId, {
    gateKeeper: await KeyVaultsGateKeeper.initWithEnvKey(),
    registry,
  });

  const account = await service.provision({ agentId, provider: 'agent-mail' });
  accountId = account.id;
});

afterEach(async () => {
  await serverDB.delete(agentInboxMessages);
  await serverDB.delete(agentAccounts);
  await serverDB.delete(users);
});

const signedHeaders = (body: string) => ({
  'content-type': 'application/json',
  'x-agentmail-signature': computeAgentMailSignature(
    WEBHOOK_SECRET,
    body,
    Math.floor(Date.now() / 1000),
  ),
});

const post = (provider: string, body: string, headers: Record<string, string>) =>
  agentApp.request(`/api/agent/accounts/webhooks/${provider}`, {
    body,
    headers,
    method: 'POST',
  });

describe('Agent inbound webhook — end to end over the real route', () => {
  it('delivers a signed inbound into the inbox and wakes the agent exactly once', async () => {
    const transcript: string[] = [];
    const body = inboundBody();

    // 1. A signed delivery lands: 200, one inbox row, one wake.
    const first = await post('agent-mail', body, signedHeaders(body));
    const firstJson = await first.json();
    transcript.push(
      `1. POST /accounts/webhooks/agent-mail (signed) -> ${first.status} created=${firstJson.created} messageId=${firstJson.messageId} wake=${firstJson.wake?.reason}`,
    );
    expect(first.status).toBe(200);
    expect(firstJson).toMatchObject({ created: true, outcome: 'delivered', success: true });

    // The delivery is kept as a signal, the mail as an `agent_mails` row, and
    // the inbox gets one item pointing at that mail.
    const received = await serverDB.select().from(signals);
    expect(received).toEqual([
      expect.objectContaining({
        accountId,
        externalId: 'evt_chain_1',
        source: 'agent-mail',
        status: 'processed',
        type: 'message.received',
      }),
    ]);
    const mails = await serverDB
      .select()
      .from(agentMails)
      .where(eq(agentMails.accountId, accountId));
    expect(mails).toEqual([
      expect.objectContaining({
        agentId,
        codes: ['839201'],
        direction: 'inbound',
        fromAddress: 'login@service.com',
        provider: 'agent-mail',
        providerMessageId: 'msg_in_chain',
        signalId: received[0].id,
        subject: 'Your verification code',
      }),
    ]);
    const rows = await serverDB
      .select()
      .from(agentInboxMessages)
      .where(eq(agentInboxMessages.accountId, accountId));
    expect(rows).toHaveLength(1);
    transcript.push(
      `2. signal ${received[0].status} -> agent_mails from=${mails[0].fromAddress} subject=${JSON.stringify(mails[0].subject)} codes=${JSON.stringify(mails[0].codes)} -> inbox readAt=${rows[0].readAt}`,
    );
    expect(rows[0]).toMatchObject({
      agentId,
      sender: 'login@service.com',
      sourceId: mails[0].id,
      sourceType: 'mail',
      title: 'Your verification code',
    });
    // The woken run received the message, so it no longer counts as unread
    // and will not be announced again on the agent's next step.
    expect(rows[0].readAt).not.toBeNull();

    // 3. The wake is a real run on the account's owner, stamped `inbox`.
    expect(agentCalls).toHaveLength(1);
    transcript.push(
      `3. AiAgentService.execAgent -> userId=${agentCalls[0].userId} agentId=${agentCalls[0].execAgent.agentId} trigger=${agentCalls[0].execAgent.trigger}`,
    );
    expect(agentCalls[0].userId).toBe(userId);
    expect(agentCalls[0].execAgent).toMatchObject({ agentId, trigger: 'inbox' });

    // The sender's words reach the run only inside the untrusted fence on the
    // user side: the sentence we write ourselves carries no sender content.
    const prompt: string = agentCalls[0].execAgent.prompt;
    // Without collaboration channels nothing is reported to the owner: no report sentence, no hook.
    const [ownSentence, fenced] = prompt.split('\n\n');
    // Nobody watches this run: it must end, not park on an approval its report would miss.
    expect(agentCalls[0].execAgent.userInterventionConfig).toEqual({ approvalMode: 'headless' });
    // Whoever wrote the mail steers this run, so it gets its mailbox and nothing else.
    expect(agentCalls[0].execAgent.exclusivePluginIds).toEqual(['builtin-agent-mail']);
    expect(agentCalls[0].execAgent.hooks).toEqual([]);
    expect(ownSentence).not.toContain('login@service.com');
    expect(ownSentence).not.toContain('839201');
    expect(fenced.startsWith('<untrusted_inbox>')).toBe(true);
    expect(fenced).toContain('"839201"');
    expect(fenced.trimEnd().endsWith('</untrusted_inbox>')).toBe(true);

    // 4. The provider retries the SAME delivery: acknowledged by its event id
    // (200, so the provider stops retrying), nothing stored or woken twice.
    const retry = await post('agent-mail', body, signedHeaders(body));
    const retryJson = await retry.json();
    transcript.push(
      `4. retry same delivery -> ${retry.status} outcome=${retryJson.outcome} execAgentCalls=${agentCalls.length}`,
    );
    expect(retry.status).toBe(200);
    expect(retryJson).toMatchObject({ outcome: 'ignored' });
    expect(agentCalls).toHaveLength(1);

    const afterRetry = await serverDB
      .select()
      .from(agentInboxMessages)
      .where(eq(agentInboxMessages.accountId, accountId));
    expect(afterRetry).toHaveLength(1);

    // 5. A forged signature is refused and stores nothing.
    const forged = await post('agent-mail', body, {
      'content-type': 'application/json',
      'x-agentmail-signature': 't=1,v1=deadbeef',
    });
    const forgedJson = await forged.json();
    transcript.push(`5. POST (forged signature) -> ${forged.status} outcome=${forgedJson.outcome}`);
    expect(forged.status).toBe(401);
    expect(agentCalls).toHaveLength(1);

    // 6. A provider this deployment does not run is a 404, not a 500.
    const unknownProvider = await post('nope-mail', body, signedHeaders(body));
    transcript.push(`6. POST (unknown provider) -> ${unknownProvider.status}`);
    expect(unknownProvider.status).toBe(404);

    // 7. A signed delivery for an address with no account cannot be routed.
    const unroutedBody = inboundBody({ address: 'nobody@lobe.id', messageId: 'msg_other' });
    const unrouted = await post('agent-mail', unroutedBody, signedHeaders(unroutedBody));
    const unroutedJson = await unrouted.json();
    transcript.push(
      `7. POST (signed, unrouted address) -> ${unrouted.status} outcome=${unroutedJson.outcome}`,
    );
    expect(unrouted.status).toBe(404);

    console.log(`\n[agent-inbound-chain]\n${transcript.join('\n')}\n[/agent-inbound-chain]\n`);
  });

  it('stores a loop-protected mail in the inbox without waking the agent', async () => {
    // GitHub's transactional mail carries `X-Auto-Response-Suppress: All`; the
    // loop verdict must not drop it — only keep it from starting a run.
    rawOverride = [
      'From: GitHub <noreply@github.com>',
      'Subject: [GitHub] Please verify your device',
      'X-Auto-Response-Suppress: All',
      '',
      'Verification code: 206069',
    ].join('\r\n');
    const body = inboundBody({ eventId: 'evt_loop', messageId: 'msg_loop' });

    const response = await post('agent-mail', body, signedHeaders(body));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      created: true,
      outcome: 'delivered',
      wake: { reason: 'loop-guard:auto_response_suppress', started: false },
    });

    // No run was started, but the mail is in the inbox, unread, so the agent
    // can still read it (and its verification code) through its mailbox.
    expect(agentCalls).toHaveLength(0);
    const mails = await serverDB
      .select()
      .from(agentMails)
      .where(eq(agentMails.accountId, accountId));
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({
      fromAddress: 'noreply@github.com',
      providerMessageId: 'msg_loop',
      subject: '[GitHub] Please verify your device',
    });
    const rows = await serverDB
      .select()
      .from(agentInboxMessages)
      .where(eq(agentInboxMessages.accountId, accountId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sender: 'noreply@github.com', sourceType: 'mail' });
    expect(rows[0].readAt).toBeNull();
  });

  it('continues a mail thread in the topic its first message woke', async () => {
    const first = inboundBody({ eventId: 'evt_thread_1', messageId: 'msg_thread_1' });
    const second = inboundBody({ eventId: 'evt_thread_2', messageId: 'msg_thread_2' });

    await post('agent-mail', first, signedHeaders(first));
    await post('agent-mail', second, signedHeaders(second));

    expect(agentCalls).toHaveLength(2);
    expect(agentCalls[0].execAgent.appContext.topicId).toBeUndefined();
    expect(agentCalls[1].execAgent.appContext).toEqual({ scope: 'agent', topicId: 'tpc_inbox_1' });
  });

  it('answers the provider with a fixed code, never the internal failure', async () => {
    execAgentFailure.next = new Error('connect ECONNREFUSED 10.0.0.12:5432 (secret-db-host)');
    const body = inboundBody({ eventId: 'evt_fail', messageId: 'msg_fail' });

    const response = await post('agent-mail', body, signedHeaders(body));
    const text = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(text).wake).toEqual({ reason: 'wake-failed', started: false });
    expect(text).not.toContain('ECONNREFUSED');
    expect(text).not.toContain('secret-db-host');
  });

  it('answers a failed wake as retryable and wakes the stored message on the retry', async () => {
    execAgentFailure.next = new Error('queue unavailable');
    const body = inboundBody({ eventId: 'evt_retry', messageId: 'msg_retry' });

    // 1. Stored, but the run did not start: the provider is asked to retry.
    const failed = await post('agent-mail', body, signedHeaders(body));
    expect(failed.status).toBe(503);
    expect((await failed.json()).wake).toEqual({ reason: 'wake-failed', started: false });

    // 2. The provider's retry of the same event is processed, not read as a
    // replay, and wakes the message stored by the first attempt.
    const retried = await post('agent-mail', body, signedHeaders(body));
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({
      created: false,
      wake: { reason: 'started', started: true },
    });

    const rows = await serverDB
      .select()
      .from(agentInboxMessages)
      .where(eq(agentInboxMessages.accountId, accountId));
    expect(rows).toHaveLength(1);
    expect(rows[0].readAt).not.toBeNull();
    expect(agentCalls).toHaveLength(2);

    // 3. Once woken, a further retry is a plain duplicate and wakes nothing.
    const again = await post('agent-mail', body, signedHeaders(body));
    expect(again.status).toBe(200);
    expect(agentCalls).toHaveLength(2);
  });

  it('wakes once when two workers handle the same delivery concurrently', async () => {
    const { AgentInboundService } = await import('../inbound');
    let wakes = 0;
    const waker = {
      wake: async () => {
        wakes += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { reason: 'started', started: true };
      },
    };
    // Each worker has its own process-local replay store, so only the row-level
    // wake claim stands between the two and a duplicate run.
    const worker = () =>
      new AgentInboundService(serverDB, {
        accountService: {
          handleInbound: async () => ({
            accountId,
            event: { eventId: 'evt_race', payload: {}, type: 'message.received' },
            message: {
              from: 'login@service.com',
              providerMessageId: 'msg_race',
              receivedAt: new Date(),
              text: 'race',
              to: 'toby-agent@lobe.id',
            },
            outcome: 'delivered',
          }),
          hasProvider: () => true,
          releaseInbound: async () => undefined,
        } as any,
        waker,
      });

    const results = await Promise.all([
      worker().handle('agent-mail', { body: '{}', headers: {} }),
      worker().handle('agent-mail', { body: '{}', headers: {} }),
    ]);

    expect(wakes).toBe(1);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
  });

  it('gives the replay claim back when delivery throws, so the retry is processed', async () => {
    const { AgentInboundService } = await import('../inbound');
    const releaseInbound = vi.fn(async () => undefined);
    const service = new AgentInboundService(serverDB, {
      accountService: {
        handleInbound: async () => ({
          // Not a uuid: the account lookup fails inside deliver().
          accountId: 'not-a-uuid',
          event: { eventId: 'evt_throws', payload: {}, type: 'message.received' },
          message: {
            from: 'a@example.com',
            providerMessageId: 'msg_throws',
            receivedAt: new Date(),
            text: 'x',
            to: 'toby-agent@lobe.id',
          },
          outcome: 'delivered',
        }),
        hasProvider: () => true,
        releaseInbound,
      } as any,
    });

    await expect(service.handle('agent-mail', { body: '{}', headers: {} })).rejects.toThrow();
    expect(releaseInbound).toHaveBeenCalledWith('agent-mail', 'evt_throws');
  });

  it('does not start a second run when recording a started wake fails', async () => {
    const { AgentInboxModel } = await import('@/database/models/agentInbox');
    const markWoken = vi
      .spyOn(AgentInboxModel, 'markWoken')
      .mockRejectedValueOnce(new Error('db blip'));

    const first = inboundBody({ eventId: 'evt_mark_1', messageId: 'msg_mark' });
    const firstJson = await (await post('agent-mail', first, signedHeaders(first))).json();
    expect(firstJson.wake).toEqual({ reason: 'started', started: true });

    // The provider retries under a new event id; the stored row is still
    // unread, but its wake claim is held, so no second run starts.
    const retry = inboundBody({ eventId: 'evt_mark_2', messageId: 'msg_mark' });
    await post('agent-mail', retry, signedHeaders(retry));

    expect(agentCalls).toHaveLength(1);
    markWoken.mockRestore();
  });

  it('keeps an authentic delivery that produced nothing as an ignored signal, once', async () => {
    const { AgentInboundService } = await import('../inbound');
    const ignored = (reason: string) =>
      new AgentInboundService(serverDB, {
        accountService: {
          handleInbound: async () => ({
            accountId,
            event: { eventId: 'evt_robot', payload: { id: 'evt_robot' }, type: 'message.received' },
            outcome: 'ignored',
            reason,
          }),
          hasProvider: () => true,
          releaseInbound: async () => undefined,
        } as any,
      });

    // A delivery the provider itself declined (e.g. a message it does not own):
    // kept as a signal with why, no mail, no wake.
    const result = await ignored('filtered').handle('agent-mail', { body: '{}', headers: {} });
    expect(result).toMatchObject({ outcome: 'ignored', status: 200 });

    // Its redelivery is acknowledged as a duplicate and not recorded again.
    await ignored('duplicate').handle('agent-mail', { body: '{}', headers: {} });

    expect(await serverDB.select().from(signals)).toEqual([
      expect.objectContaining({ error: 'filtered', externalId: 'evt_robot', status: 'ignored' }),
    ]);
    expect(await serverDB.select().from(agentMails)).toHaveLength(0);
    expect(agentCalls).toHaveLength(0);
  });

  it('keeps what an attachment-only mail carried', async () => {
    const { AgentInboundService } = await import('../inbound');
    const service = new AgentInboundService(serverDB, {
      accountService: {
        handleInbound: async () => ({
          accountId,
          event: { eventId: 'evt_photo', payload: {}, type: 'message.received' },
          message: {
            from: 'sender@example.com',
            mail: {
              attachments: [{ contentType: 'image/jpeg', filename: 'p.jpg', index: 0, size: 2048 }],
              cc: [],
              references: [],
              replyTo: [],
              to: [{ address: 'toby-agent@lobe.id' }],
            },
            providerMessageId: 'msg_photo_only',
            receivedAt: new Date(),
            text: '',
            to: 'toby-agent@lobe.id',
          },
          outcome: 'delivered',
        }),
        hasProvider: () => true,
        releaseInbound: async () => undefined,
      } as any,
    });

    await service.handle('agent-mail', { body: '{}', headers: {} });

    const [row] = await serverDB
      .select()
      .from(agentMails)
      .where(eq(agentMails.providerMessageId, 'msg_photo_only'));
    expect(row.attachments).toEqual([
      { contentType: 'image/jpeg', filename: 'p.jpg', index: 0, size: 2048 },
    ]);
  });

  it('summarizes the inbox as an unread count and nothing a sender wrote', async () => {
    // A delivery whose wake did not start stays unread for the next turn.
    execAgentFailure.next = new Error('no run');
    const body = inboundBody();
    await post('agent-mail', body, signedHeaders(body));

    const { AgentInboxService } = await import('../inbox');
    const summary = await AgentInboxService.summary(serverDB, agentId);

    expect(summary).toEqual({ unreadCount: 1 });
  });

  it('keeps recording but stops waking once one sender exceeds the wake budget', async () => {
    const { INBOUND_WAKE_LIMITS } = await import('../inbound');
    const deliveries = INBOUND_WAKE_LIMITS.perSender + 2;
    const reasons: string[] = [];

    for (let i = 0; i < deliveries; i++) {
      const body = inboundBody({ eventId: `evt_flood_${i}`, messageId: `msg_flood_${i}` });
      const response = await post('agent-mail', body, signedHeaders(body));
      reasons.push((await response.json()).wake?.reason);
    }

    const rows = await serverDB
      .select()
      .from(agentInboxMessages)
      .where(eq(agentInboxMessages.accountId, accountId));
    expect(rows).toHaveLength(deliveries);
    expect(agentCalls).toHaveLength(INBOUND_WAKE_LIMITS.perSender);
    expect(reasons.slice(INBOUND_WAKE_LIMITS.perSender)).toEqual(['rate-limited', 'rate-limited']);
  });
});
