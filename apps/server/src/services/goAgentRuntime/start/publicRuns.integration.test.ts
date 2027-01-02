// @vitest-environment node
/**
 * Starts, follows and answers runs through the public API only, on the previous engine and on the
 * Go engine, and compares what its caller gets. A caller does not know which engine a run has.
 *
 * Runs like parity.integration.test.ts.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { isGoOperation } from '@lobechat/const/operationId';
import RunRoutes from '@lobechat/openapi/src/routes/runs.route';
import type { Run, RunEvent } from '@lobechat/openapi/src/types/run.type';
import { RunEventSchema, RunSchema } from '@lobechat/openapi/src/types/run.type';
import { omit } from 'es-toolkit/compat';
import { Hono } from 'hono';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { ToolExecutionService } from '@/server/services/toolExecution';

import { agentId, type Engine, type Scenario, topicId, userId } from './flow.testHelper';
import { openPlayers, type Players } from './players.testHelper';
import { runShare } from './share.testHelper';

const { database } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  process.env.REDIS_URL = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `runs-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return { database: { current: undefined as unknown } };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));
vi.mock('@/database/models/rbac', () => ({
  RbacModel: class {
    hasAnyPermission = async () => true;
  },
}));
vi.mock('@lobechat/openapi/src/middleware/auth', () => ({
  requireAuth: async (_: unknown, next: () => Promise<void>) => next(),
}));

const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;

const app = new Hono();
app.use('*', async (c, next) => {
  c.set('userId' as never, userId as never);
  await next();
});
app.route('/', RunRoutes);

const send = async (method: string, url: string, body?: unknown) =>
  app.request(url, {
    method,
    ...(body !== undefined && {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  });
const call = async <T = any>(method: string, url: string, body?: unknown): Promise<T> => {
  const response = await send(method, url, body);
  const { data, ...rest } = (await response.json()) as { data: T };
  if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${JSON.stringify(rest)}`);
  return data;
};
const getRun = async (id: string) => RunSchema.parse(await call('GET', `/${id}`)) as Run;

const parse = (text: string) =>
  text
    .split('\n\n')
    .filter((block) => block.trim() && !block.startsWith(':'))
    .map((block) => {
      const data = block.split('\n').find((line) => line.startsWith('data:'))!;
      return RunEventSchema.parse(JSON.parse(data.slice(5))) as RunEvent;
    });

/** Reads a stream until the server closes it. */
const follow = async (id: string, after?: string) => {
  const response = await app.request(`/${id}/events`, {
    ...(after && { headers: { 'Last-Event-ID': after } }),
  });
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return parse(text);
};

/** Reads a stream until it told something, and drops the connection then. */
const followUntil = async (id: string, type: RunEvent['type'], after?: string) => {
  const response = await app.request(`/${id}/events`, {
    ...(after && { headers: { 'Last-Event-ID': after } }),
  });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw new Error(`There was no ${type}: ${text}`);
    text += value;
    const events = parse(text.slice(0, text.lastIndexOf('\n\n') + 1));
    const at = events.findIndex((event) => event.type === type);
    if (at < 0) continue;
    await reader.cancel();
    return events.slice(0, at + 1);
  }
};

/** What a caller sees of events, without what differs between any two runs. */
const seen = (events: RunEvent[]) => {
  const told: { data: any; hasId: boolean; stepIndex: number; type: string }[] = [];
  for (const { data, id, stepIndex, type } of events) {
    const last = told.at(-1);
    // How a text is cut into pieces is chance.
    if (type.endsWith('.delta') && last?.type === type) last.data.delta += (data as any).delta;
    else told.push({ data: structuredClone(data), hasId: !!id, stepIndex, type });
  }
  return JSON.parse(
    JSON.stringify(told).replaceAll(/"messageId":"[^"]+"/g, '"messageId":"message"'),
  );
};

/** Which of the calls that run at once is over first is chance. */
const inCallOrder = (events: ReturnType<typeof seen>) => {
  const isEnd = ({ type }: { type: string }) => type === 'tool_call.completed';
  return events.flatMap((event: any, index: number) => {
    if (!isEnd(event)) return [event];
    if (index > 0 && isEnd(events[index - 1])) return [];
    const next = events.findIndex((other: any, at: number) => at > index && !isEnd(other));
    return events
      .slice(index, next)
      .sort((a: any, b: any) => a.data.toolCall.id.localeCompare(b.data.toolCall.id));
  });
};

/** The previous engine counts what it used per run, and an answer makes another run there. */
const sumOf = (usages: Run['usage'][]) =>
  usages.reduce<Record<string, number>>((sum, usage) => {
    for (const [name, value] of Object.entries(usage ?? {}))
      if (typeof value === 'number') sum[name] = (sum[name] ?? 0) + value;
    return sum;
  }, {});

/** Of a run, what does not depend on the engine by design. */
const shownOf = ({ id: _, result, usage, ...run }: Run) => ({
  completionReason: run.completionReason,
  continues: !!run.continuedByRunId,
  error: run.error,
  pendingInterventionCount: run.pendingInterventionCount,
  pendingToolCalls: run.pendingToolCalls,
  result: result?.content,
  status: run.status,
  trigger: run.trigger,
  usage,
});

const look = (id: string) => ({ args: {}, id, name: 'builtin-skills____listSkills' });
const question = (id: string) => ({
  args: {
    questions: [
      {
        header: 'Color',
        multiSelect: false,
        options: ['red', 'blue'].map((label) => ({ description: label, label })),
        question: 'Which color?',
      },
    ],
  },
  id,
  name: 'lobe-user-interaction____askUserQuestion',
});
const asking = { allowList: [], approvalMode: 'allow-list' };

interface Part {
  events: RunEvent[];
  id: string;
}
interface Caller {
  /** Answers what the last run waits for, and follows the one that goes on. */
  answer: (interventionId: string, body: unknown) => Promise<Part>;
  engine: Engine;
  /** Keeps something for the comparison. */
  note: (name: string, value: unknown) => void;
  /** Each run and what was told of it while it was going on. */
  parts: Part[];
}
type Story = Pick<Scenario, 'agent' | 'end' | 'replies'> & {
  /** What the engines do not count alike: what was stopped counts only in the previous one. */
  uncounted?: string[];
  body?: object;
  /** Goes on after the first run stopped. */
  next?: (caller: Caller) => Promise<unknown>;
  /** While the first run is followed. */
  while?: (id: string, caller: Caller) => Promise<unknown>;
};

describe.skipIf(!redisUrl)('runs of the public API on both engines', () => {
  runShare();
  let players: Players;

  beforeAll(async () => {
    players = await openPlayers(database, redisUrl!, new Redis(redisUrl!));
  }, 300_000);
  afterAll(() => players?.close());

  const tell = async (story: Story, engine: Engine) => {
    const notes: Record<string, unknown> = {};
    const parts: Part[] = [];
    const listen = async (id: string) => {
      const events = await follow(id);
      // Told again, and from every place in the middle, it is the same.
      expect(seen(await follow(id)), `${engine}: again`).toEqual(seen(events));
      for (const [index, event] of events.slice(0, -1).entries())
        if (event.id)
          expect(
            seen(await follow(id, event.id)),
            `${engine}: after ${event.type} ${event.id}`,
          ).toEqual(seen(events.slice(index + 1)));
      const ids = events.flatMap((event) => event.id ?? []);
      expect(new Set(ids).size, `${engine}: ids`).toBe(ids.length);
      const part = { events, id };
      parts.push(part);
      return part;
    };
    const caller: Caller = {
      answer: async (interventionId, body) => {
        const { id } = parts.at(-1)!;
        const answer = await call('POST', `/${id}/interventions/${interventionId}`, body);
        expect(answer.interventionId).toBe(interventionId);
        // Whoever reads the first one again is not asked the same. It may wait for another call by now.
        const { items } = await call('GET', `/${id}/interventions`);
        expect(items.map((item: { id: string }) => item.id)).not.toContain(interventionId);
        expect(answer.continuedByRunId === id).toBe(engine === 'go-v1');
        expect((await getRun(id)).continuedByRunId).toBe(
          engine === 'go-v1' ? null : answer.continuedByRunId,
        );
        return listen(answer.continuedByRunId);
      },
      engine,
      note: (name, value) => {
        notes[name] = value;
      },
      parts,
    };
    let first: Promise<unknown> | undefined;
    const { requests } = await players.play(
      {
        act: async ({ operationId }) => {
          await story.while?.(operationId, caller);
          await first;
          await story.next?.(caller);
        },
        agent: story.agent,
        end: story.end,
        replies: story.replies,
        send: { trigger: 'api' } as Partial<InternalExecAgentParams>,
        start: async () => {
          const run = await call('POST', '/', {
            agentId,
            input: 'What can you do?',
            topicId,
            ...story.body,
          });
          expect(run.status).toBe('queued');
          expect(isGoOperation(run.id)).toBe(engine === 'go-v1');
          first = listen(run.id);
          first.catch(() => {});
          return { operationId: run.id };
        },
      },
      engine,
    );

    const runs = [];
    for (const id of new Set(parts.map(({ id }) => id))) runs.push(await getRun(id));
    return {
      notes,
      parts: parts.map(({ events }) => inCallOrder(seen(events))),
      // The API gives each message an id of its own.
      requests: requests.map(({ body }) => body.replaceAll(/msg_\w+?(?=_\d|\W)/g, 'message')),
      run: {
        ...shownOf(runs.at(-1)!),
        usage: omit(sumOf(runs.map(({ usage }) => usage)), story.uncounted ?? []),
      },
    };
  };

  const compare = async (story: () => Story) => {
    const expected = await tell(story(), 'legacy');
    const dump = (name: string, value: unknown) => {
      const place = process.env.AGENT_RUNTIME_INTEROP_DUMP;
      if (!place) return;
      const file = `${expect.getState().currentTestName}-${name}.json`;
      writeFileSync(path.join(place, file.replaceAll(/[^\w.]+/g, '-')), JSON.stringify(value));
    };
    dump('previous', expected);
    if (process.env.ONLY_PREVIOUS) return;
    players.worker.log.length = 0;
    const actual = await tell(story(), 'go-v1').catch((error) => {
      throw new Error(`${error.stack}\n${players.worker.log.join('').slice(-6000)}`);
    });
    dump('go', actual);
    expect(actual).toEqual(expected);
  };

  const answer = { text: 'I can write.' };
  const asks = (...ids: string[]) => ({ calls: ids.map(look), text: 'Let me look.' });

  /** Every call waits until this is released. */
  const holdCalls = () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    const { executeTool } = ToolExecutionService.prototype;
    const execute = vi.spyOn(ToolExecutionService.prototype, 'executeTool');
    execute.mockImplementation(async function (this: ToolExecutionService, ...args) {
      await hold;
      return executeTool.apply(this, args);
    });
    return () => {
      release();
      execute.mockRestore();
    };
  };

  describe('a run that needs nobody', { timeout: 120_000 }, () => {
    it('answers', () => compare(() => ({ replies: [answer] })));
    it('calls a tool', () => compare(() => ({ replies: [asks('call_1'), answer] })));
    it('calls tools at once and one after another', () =>
      compare(() => ({ replies: [asks('call_1', 'call_2'), asks('call_3'), answer] })));
    it('calls a tool without a text', () =>
      compare(() => ({ replies: [{ calls: [look('call_1')] }, answer] })));
    it('fails', () =>
      compare(() => ({ end: 'error', replies: [{ status: 400, text: 'Not like this.' }] })));
    it('fails after a tool', () =>
      compare(() => ({
        end: 'error',
        replies: [asks('call_1'), { status: 400, text: 'Not like this.' }],
      })));
    it('is followed over several connections', () =>
      compare(() => {
        let release = () => {};
        const hold = new Promise<void>((resolve) => (release = resolve));
        const releaseCalls = holdCalls();
        return {
          replies: [{ ...asks('call_1'), hold }, answer],
          while: async (id, { note }) => {
            const events = await followUntil(id, 'message.delta');
            release();
            events.push(...(await followUntil(id, 'tool_call.started', events.at(-1)!.id!)));
            releaseCalls();
            events.push(...(await follow(id, events.at(-1)!.id!)));
            expect(seen(events)).toEqual(seen(await follow(id)));
            note('told', seen(events));
          },
        };
      }));
    it('is cancelled', () =>
      compare(() => {
        let release = () => {};
        const hold = new Promise<void>((resolve) => (release = resolve));
        return {
          end: 'interrupted',
          // The previous engine still reads the answer to its end.
          uncounted: ['inputTokens', 'outputTokens', 'totalTokens'],
          replies: [{ hold, text: 'I can' }],
          while: async (id, { note }) => {
            await followUntil(id, 'message.delta');
            note('cancel', { ...(await call('POST', `/${id}/cancel`)), id: undefined });
            await vi.waitFor(
              async () => expect((await getRun(id)).status).toBe('cancelled'),
              10_000,
            );
            release();
          },
        };
      }));
    it('is cancelled while it makes a call', () =>
      compare(() => {
        const release = holdCalls();
        return {
          end: 'interrupted',
          uncounted: ['toolCalls'],
          replies: [asks('call_1')],
          while: async (id, { note }) => {
            await followUntil(id, 'tool_call.started');
            note('cancel', { ...(await call('POST', `/${id}/cancel`)), id: undefined });
            release();
          },
        };
      }));
  });

  describe('a run that waits', { timeout: 180_000 }, () => {
    it('goes on after an approval', () =>
      compare(() => ({
        body: asking,
        replies: [asks('call_1'), answer],
        next: async ({ answer, note, parts }) => {
          note('waiting', shownOf(await getRun(parts[0].id)));
          note('open', await call('GET', `/${parts[0].id}/interventions`));
          await answer('call_1', { action: 'approve' });
          note('closed', await call('GET', `/${parts[1].id}/interventions`));
        },
      })));
    it.each([
      ['stops the call', { action: 'reject', reason: 'Not this one' }],
      ['goes on without it', { action: 'reject', continue: true }],
    ])('takes a refusal that %s', (_, body) =>
      compare(() => ({
        body: asking,
        replies: [asks('call_1'), answer],
        next: ({ answer }) => answer('call_1', body),
      })),
    );
    it('asks again for the next call', () =>
      compare(() => ({
        body: asking,
        replies: [asks('call_1'), asks('call_2'), answer],
        next: async ({ answer }) => {
          await answer('call_1', { action: 'approve' });
          await answer('call_2', { action: 'approve' });
        },
      })));
    it('takes the answers to several calls one by one', () =>
      compare(() => ({
        body: asking,
        replies: [asks('call_1', 'call_2'), answer],
        next: async ({ answer }) => {
          await answer('call_2', { action: 'approve' });
          await answer('call_1', { action: 'approve' });
        },
      })));
    it('makes the calls that need nobody first', () =>
      compare(() => ({
        body: { allowList: ['builtin-skills/listSkills'], approvalMode: 'allow-list' },
        replies: [
          {
            calls: [
              { args: { name: 'none' }, id: 'call_1', name: 'builtin-skills____getSkill' },
              look('call_2'),
            ],
            text: 'Let me look.',
          },
          answer,
        ],
        next: ({ answer }) => answer('call_1', { action: 'approve' }),
      })));
    it.each([
      ['answered', { action: 'answer', answers: { 'Which color?': 'red' }, content: 'red' }],
      ['skipped', { action: 'skip', reason: 'No idea' }],
    ])('has its question %s', (_, body) =>
      compare(() => ({
        agent: { chatConfig: { enableAgentMode: true }, plugins: ['lobe-user-interaction'] },
        body: asking,
        replies: [{ calls: [question('call_1')], text: 'One question.' }, answer],
        next: async ({ answer, note, parts }) => {
          note('open', await call('GET', `/${parts[0].id}/interventions`));
          await answer('call_1', body);
        },
      })),
    );
    it('has its contexts replaced, before and after an answer', () => {
      const page = (text: string) => ({ contexts: [{ content: text, name: 'page' }] });
      return compare(() => {
        const replace = (id: string, text: string) => call('PUT', `/${id}/context`, page(text));
        return {
          body: { ...asking, ...page('The first page') },
          replies: [asks('call_1'), asks('call_2'), answer],
          next: async ({ answer, note, parts }) => {
            await answer('call_1', { action: 'approve' });
            const { id } = parts.at(-1)!;
            note('replaced', { ...(await replace(id, 'The second page')), id: undefined });
            await answer('call_2', { action: 'approve' });
            for (const [index, text] of ['first', 'first', 'second'].entries())
              expect(players.vendor.requests[index].body).toContain(`The ${text} page`);
            const late = await send('PUT', `/${parts.at(-1)!.id}/context`, page('Too late'));
            note('late', [late.status, (await late.json()).message]);
          },
        };
      });
    });
    it('is cancelled', () =>
      compare(() => ({
        body: asking,
        end: 'interrupted',
        replies: [asks('call_1')],
        next: async ({ note, parts }) => {
          note('cancel', { ...(await call('POST', `/${parts[0].id}/cancel`)), id: undefined });
          parts.push({ events: await follow(parts[0].id), id: parts[0].id });
        },
      })));
  });
});
