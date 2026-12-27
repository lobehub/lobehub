import { createInstance } from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';

import zhCN from '../../../../../locales/zh-CN/chat.json';
import { buildAnnotationMessage } from './message';

const i18n = createInstance();
const annotation = (quote: string, start: number, note: string) => ({
  anchor: { end: start + quote.length, quote, start },
  id: note,
  note,
});

describe('buildAnnotationMessage', () => {
  beforeAll(() =>
    i18n.init({
      interpolation: { escapeValue: false },
      keySeparator: false,
      lng: 'zh-CN',
      resources: { 'zh-CN': { chat: zhCN } },
    }),
  );
  const build = (
    annotations: ReturnType<typeof annotation>[],
    title = '行程安排',
    agentDocumentId?: string,
  ) =>
    buildAnnotationMessage(annotations, {
      agentDocumentId,
      t: i18n.getFixedT('zh-CN', 'chat'),
      title,
      url: 'https://app.lobehub.com/docs/doc-1',
    });

  it('links the document and lists annotations in reading order', () => {
    expect(
      build([annotation('早市', 90, '为什么是空的'), annotation('两天一晚', 10, '口径写清楚')]),
    ).toBe(
      [
        '看下我在[行程安排](https://app.lobehub.com/docs/doc-1)上的 2 条标注：',
        '1. 「两天一晚」：口径写清楚',
        '2. 「早市」：为什么是空的',
      ].join('\n'),
    );
  });

  it('keeps a quote across table cells on one line and shortens a long one', () => {
    const [, cells, long] = build([
      annotation('周六\n划船\n爬山', 0, 'a'),
      annotation('字'.repeat(400), 50, 'b'),
    ]).split('\n');

    expect(cells).toBe('1. 「周六 划船 爬山」：a');
    expect(long).toBe(`2. 「${'字'.repeat(80)}…${'字'.repeat(80)}」：b`);
  });

  it('drops brackets from the title, which would end the link early', () => {
    expect(build([annotation('x', 0, 'n')], '[草稿] 统计')).toContain('[草稿 统计](https://');
  });

  it("refers to the agent's own document by its reference tag, which the agent reads", () => {
    expect(build([annotation('x', 0, 'n')], '行程安排', 'adoc-1')).toContain(
      '<refer_document name="行程安排" id="adoc-1" />上的 1 条标注',
    );
  });
});
