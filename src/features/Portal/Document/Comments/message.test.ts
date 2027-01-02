import type { DocumentCommentItem } from '@lobechat/types';
import { createInstance } from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';

import zhCN from '../../../../../locales/zh-CN/chat.json';
import { buildHandoffMessage, type HandoffThread } from './message';

const i18n = createInstance();
const comment = (content: string, extra: Partial<DocumentCommentItem> = {}) => {
  const authorUserId = extra.authorUserId ?? 'me';
  return {
    author: { fullName: authorUserId, username: null },
    authorUserId,
    content,
    deletedAt: null,
    selectionAnchor: null,
    ...extra,
  } as DocumentCommentItem;
};
const onRun = (
  quote: string,
  start: number,
  note: string,
  replies: DocumentCommentItem[] = [],
): HandoffThread => ({
  replies,
  root: comment(note, { selectionAnchor: { end: start + quote.length, quote, start } }),
});

describe('buildHandoffMessage', () => {
  beforeAll(() =>
    i18n.init({
      interpolation: { escapeValue: false },
      keySeparator: false,
      lng: 'zh-CN',
      resources: { 'zh-CN': { chat: zhCN } },
    }),
  );
  const build = (threads: HandoffThread[], title = '行程安排', agentDocumentId?: string) =>
    buildHandoffMessage(threads, {
      agentDocumentId,
      myId: 'me',
      t: i18n.getFixedT('zh-CN', 'chat'),
      title,
      url: 'https://app.lobehub.com/docs/doc-1',
    });

  it('links the document and lists comments in reading order, whole-document ones last', () => {
    expect(
      build([
        { replies: [], root: comment('整体不错') },
        onRun('早市', 90, '为什么是空的'),
        onRun('两天一晚', 10, '口径写清楚'),
      ]),
    ).toBe(
      [
        '看下[行程安排](https://app.lobehub.com/docs/doc-1)上的 3 条评论：',
        '1. 「两天一晚」：口径写清楚',
        '2. 「早市」：为什么是空的',
        '3. 整体不错',
      ].join('\n'),
    );
  });

  it('carries the discussion, naming who said what and leaving out deleted replies', () => {
    const [, ...lines] = build([
      onRun('早市', 90, '几点开', [
        comment('六点', { authorUserId: 'ann' }),
        comment('', { authorUserId: 'ann', deletedAt: new Date() }),
        comment('那就六点到'),
      ]),
    ]).split('\n');

    expect(lines).toEqual(['1. 「早市」：me：几点开', '- ann：六点', '- me：那就六点到']);
  });

  it('writes a mention as a name, which notifies no one from the input', () => {
    expect(build([onRun('x', 0, '<mention name="Ann" id="user-1" /> 看下')])).toContain(
      '「x」：@Ann 看下',
    );
  });

  it('keeps a quote across table cells on one line and shortens a long one', () => {
    const [, cells, long] = build([
      onRun('周六\n划船\n爬山', 0, 'a'),
      onRun('字'.repeat(400), 50, 'b'),
    ]).split('\n');

    expect(cells).toBe('1. 「周六 划船 爬山」：a');
    expect(long).toBe(`2. 「${'字'.repeat(80)}…${'字'.repeat(80)}」：b`);
  });

  it('drops brackets from the title, which would end the link early', () => {
    expect(build([onRun('x', 0, 'n')], '[草稿] 统计')).toContain('[草稿 统计](https://');
  });

  it("refers to the agent's own document by its reference tag, which the agent reads", () => {
    expect(build([onRun('x', 0, 'n')], '行程安排', 'adoc-1')).toContain(
      '<refer_document name="行程安排" id="adoc-1" />上的 1 条评论',
    );
  });
});
