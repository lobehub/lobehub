import { crawlResultsPrompt, searchResultsPrompt } from '@lobechat/prompts';
import { estimateTextTokens } from '@lobechat/token-estimator';
import { describe, expect, it } from 'vitest';

import type { Message, PipelineContext } from '../types';
import { StaleToolResultTrimProcessor } from './StaleToolResultTrim';

const user = { content: 'next', role: 'user' };
const web = (apiName: string, content: string): Message => ({
  content,
  plugin: { apiName, identifier: 'lobe-web-browsing' },
  role: 'tool',
  tool_call_id: `call-${apiName}`,
});
const context = (messages: Message[]): PipelineContext => ({
  initialState: { messages: [] },
  isAborted: false,
  messages,
  metadata: {},
});
const tokens = (messages: Message[]) =>
  messages.reduce((sum, m) => sum + estimateTextTokens(String(m.content)), 0);

const search = (id: number, items = 1) =>
  web(
    'search',
    searchResultsPrompt(
      Array.from({ length: items }, (_, i) => ({
        content: '湖'.repeat(8000 / items),
        title: 'Lake',
        url: `https://example.org/search/${id}/${i}`,
      })),
    ),
  );

const deadLink = {
  content: 'Dead link (HTTP 404). This is a final answer — do not retry this URL.',
  errorMessage: 'Not Found',
  errorType: 'PageNotFoundError',
  url: 'https://example.org/gone',
};

describe('closed-turn web history budget', () => {
  it.each([
    { items: 2, searches: 2 },
    { items: 1, searches: 3 },
  ])(
    'keeps all sources from $searches searches of $items hits without pluginState',
    async ({ items, searches }) => {
      const results = Array.from({ length: searches }, (_, i) => search(i, items));
      const { messages } = await new StaleToolResultTrimProcessor().process(
        context([user, ...results, user]),
      );
      const tools = messages.slice(1, -1);

      expect(tokens(tools)).toBeLessThanOrEqual(12_000);
      expect(tools.at(-1)).toEqual(results.at(-1));
      for (const [index, result] of tools.entries()) {
        for (let i = 0; i < items; i++) {
          expect(result.content).toContain(`https://example.org/search/${index}/${i}`);
        }
        expect(result.content).toContain('</searchResults>');
      }
    },
  );

  it('retains a failed page and its retry guidance after a long successful page', async () => {
    const mixed = web(
      'crawlMultiPages',
      crawlResultsPrompt([{ content: '水'.repeat(8000), url: 'https://example.org/ok' }, deadLink]),
    );
    const latest = search(1);
    const { messages } = await new StaleToolResultTrimProcessor().process(
      context([user, mixed, latest, user]),
    );

    expect(tokens(messages.slice(1, -1))).toBeLessThanOrEqual(12_000);
    expect(messages[2]).toEqual(latest);
    expect(messages[1].content).toContain('https://example.org/ok');
    for (const value of Object.values(deadLink)) expect(messages[1].content).toContain(value);
    expect(messages[1].content).toContain('</crawlResults>');
  });

  it('retains only delivered sources and crawl guidance during ordinary stale trims', async () => {
    const hidden = 'https://example.org/not-delivered';
    const signedUrl = `https://example.org/report?signature=${'x'.repeat(2100)}`;
    const old = {
      ...web(
        'search',
        searchResultsPrompt([
          { content: '湖'.repeat(4000), title: 'Lake', url: 'https://example.org/lake' },
          { title: 'Report', url: signedUrl },
        ]),
      ),
      pluginState: { results: [{ url: hidden }] },
    };
    const guidance = '<guidance>Do not keep retrying failed crawls.</guidance>';
    const crawl = crawlResultsPrompt([
      { content: '河'.repeat(3000), url: 'https://example.org/river' },
      deadLink,
      { errorMessage: 'Timeout', errorType: 'NetworkError', url: 'https://example.org/slow' },
    ]);
    const { messages, metadata } = await new StaleToolResultTrimProcessor({
      keepRecentMessages: 1,
      minTotalToolChars: 0,
    }).process(context([user, old, web('crawlMultiPages', `${crawl}\n${guidance}`), user]));

    expect(metadata.staleToolResultTrim?.byRule).toEqual({ staleCrawlResult: 2 });
    expect(tokens(messages.slice(1, -1))).toBeLessThanOrEqual(12_000);
    expect(messages[1].content).toContain(signedUrl);
    expect(messages[1].content).not.toContain(hidden);
    expect(messages[2].content).toContain('河');
    expect(messages[2].content).toContain('https://example.org/slow');
    expect(messages[2].content).toContain('Timeout');
    expect(messages[2].content).toContain(guidance);
    for (const value of Object.values(deadLink)) expect(messages[2].content).toContain(value);
  });

  it('charges source lists before keeping newer bodies and discards bulky search metadata', async () => {
    const searches = Array.from({ length: 8 }, (_, i) =>
      web(
        'search',
        searchResultsPrompt(
          Array.from({ length: 30 }, (_, j) => ({
            thumbnail: `data:image/png;base64,${'x'.repeat(500)}`,
            title: 'A lake in the Alps',
            url: `https://example.org/alps/${i}/lake-${j}?lang=en&region=west`,
          })),
        ),
      ),
    );
    const { messages } = await new StaleToolResultTrimProcessor().process(
      context([user, ...searches, search(9), user]),
    );
    const tools = messages.slice(1, -1);

    expect(tokens(tools)).toBeLessThanOrEqual(12_000);
    for (const [i, result] of tools.slice(0, -1).entries()) {
      expect(result.content).not.toContain('data:image');
      for (let j = 0; j < 30; j++) {
        expect(result.content).toContain(`/alps/${i}/lake-${j}?lang=en&amp;region=west`);
      }
    }
    expect(tools.at(-1)?.content).toContain('https://example.org/search/9/0');
  });

  it('keeps error guidance ahead of successful sources when URLs alone exceed 12k', async () => {
    const crawls = Array.from({ length: 12 }, (_, i) => {
      const pages = Array.from({ length: 5 }, (_, j) => ({
        content: 'lake',
        url: `https://example.org/${i}/${j}?signature=${'xg3b-1458-aaa-bc3d'.repeat(30)}`,
      }));
      return web(
        'crawlMultiPages',
        crawlResultsPrompt([...pages, { ...deadLink, url: `${deadLink.url}/${i}` }]),
      );
    });
    const { messages } = await new StaleToolResultTrimProcessor().process(
      context([user, ...crawls, user]),
    );
    const tools = messages.slice(1, -1);
    expect(tokens(tools)).toBeLessThanOrEqual(12_000);
    for (const [i, result] of tools.entries()) {
      expect(result.content).toContain(`${deadLink.url}/${i}`);
      expect(result.content).toContain(deadLink.content);
    }
    expect(tools.at(-1)?.content).toContain('https://example.org/11/4');
  });

  it('shares 12k estimated tokens across recent searches and crawls, counting the notices', async () => {
    const old = web('search', '检索'.repeat(3000));
    const recent = web('crawlMultiPages', '湖泊'.repeat(2000));
    const newest = web('crawlSinglePage', '流水'.repeat(4000));
    const call = {
      content: '',
      role: 'assistant',
      tools: [{ ...old.plugin, arguments: '{"query":"lake"}' }],
    };
    const result = await new StaleToolResultTrimProcessor().process(
      context([user, call, old, recent, newest, user]),
    );

    expect(tokens(result.messages.slice(2, 5))).toBeLessThanOrEqual(12_000);
    expect(result.messages[1]).toEqual(call);
    expect(result.messages[2]).toMatchObject({
      content: expect.stringContaining('trimmed'),
      tool_call_id: old.tool_call_id,
    });
    expect(result.messages[4]).toEqual(newest);
    expect(old.content).toHaveLength(6000);
    expect(result.metadata.staleToolResultTrim?.byRule).toMatchObject({ webHistoryBudget: 2 });
  });

  it('keeps small results up to the budget and caps their sum even across a warm follow-up', async () => {
    const processor = new StaleToolResultTrimProcessor({
      keepRecentMessages: 1,
      minTotalToolChars: 0,
      warmRemainingStepsEstimate: 0,
    });
    const small = Array.from({ length: 24 }, () => web('search', '水'.repeat(500)));
    const done = { content: 'answer', createdAt: 1000, role: 'assistant' };
    const followUp = { ...user, createdAt: 2000 };
    const exact = [user, ...small, done, followUp];
    expect((await processor.process(context(exact))).messages).toEqual(exact);

    const recent = web('crawlSinglePage', '河'.repeat(2000));
    const result = await processor.process(context([user, ...small, recent, done, followUp]));
    expect(result.metadata.staleToolResultTrim?.cacheWarm).toBe(true);
    expect(tokens(result.messages.filter((m) => m.role === 'tool'))).toBeLessThanOrEqual(12_000);
    expect(result.messages.at(-3)).toEqual(recent);
  });

  it('never budgets the running operation, errors, or unrelated tools', async () => {
    const page = web('crawlSinglePage', '网页'.repeat(7000));
    const other = { ...page, plugin: { apiName: 'search', identifier: 'other' } };
    const error = { ...page, pluginError: { message: 'failed' } };
    const messages = [
      user,
      other,
      error,
      user,
      page,
      { ...user, metadata: { steer: true } },
      page,
      { ...user, meta: { virtualLastUser: true } },
    ];

    expect((await new StaleToolResultTrimProcessor().process(context(messages))).messages).toEqual(
      messages,
    );
    const closed = [...messages, user];
    for (const config of [
      { enabled: false },
      { protectedToolIdentifiers: ['lobe-web-browsing'] },
    ]) {
      expect(
        (await new StaleToolResultTrimProcessor(config).process(context(closed))).messages,
      ).toEqual(closed);
    }
    const result = await new StaleToolResultTrimProcessor().process(context(closed));
    expect(result.messages.slice(0, 4)).toEqual(messages.slice(0, 4));
    expect(tokens([result.messages[4], result.messages[6]])).toBeLessThanOrEqual(12_000);
    expect(result.messages[6].content).toContain('网页');
  });

  it('does not restore evicted results when newer ones age into the ordinary excerpt window', async () => {
    const page = web('crawlSinglePage', '水'.repeat(8000));
    const processor = new StaleToolResultTrimProcessor({
      keepRecentMessages: 4,
      minTotalToolChars: 0,
    });
    const history = [user, page, page, { ...user, createdAt: 1000 }];
    const first = await processor.process(context(history));
    expect(first.messages[1].content).toContain('trimmed');
    expect(first.messages[2]).toEqual(page);
    const padding = Array.from({ length: 4 }, () => ({ content: 'ok', role: 'assistant' }));
    const later = await processor.process(context([...history, ...padding, user]));
    expect(later.messages[1]).toEqual(first.messages[1]);
    expect(later.messages[2].content).toContain('stale web-browsing');
  });
});
