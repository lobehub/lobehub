import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { PresentationHandle } from '@betteroffice/pptx';
import { initWasm, openPresentation } from '@betteroffice/pptx';
import { beforeAll, describe, expect, it } from 'vitest';

import type { SlideSpec } from '../types';
import { MAX_SLIDE_ITEMS } from '../types';
import { buildBlankDeck, contrast, LAYOUT_PATHS, resolveDeckTheme } from './blankDeck';
import { buildDeck } from './buildDeck';
import { compileSlideEdits } from './compile';
import { withExpectations } from './expect';
import { describeDeck } from './outline';
import { findSlide, listShapes, shapeRect, shapeText, slideRef, toEmu } from './refs';
import type { SlideEdit } from './types';
import { SlideEditError } from './types';

const SPEC: SlideSpec[] = [
  { layout: 'cover', subtitle: '2026 年 Q4', title: '经营回顾' },
  {
    items: [{ text: '收入同比增长 23%' }, { text: '华东贡献 45%' }],
    layout: 'bullets',
    title: '要点',
  },
  {
    items: [
      { text: '两地同时发布', title: '发布' },
      { text: '七天内回访', title: '回访' },
    ],
    layout: 'cards',
    notes: '讲慢一点',
    title: '动作',
  },
];

beforeAll(async () => {
  const entry = createRequire(import.meta.url).resolve('@betteroffice/pptx');
  await initWasm(readFileSync(path.join(path.dirname(entry), 'generated/pptx_wasm_bg.wasm')));
});

const deck = (spec = SPEC) => {
  const theme = resolveDeckTheme({});
  const handle = openPresentation(buildBlankDeck(theme));
  buildDeck(handle, spec, theme);
  return openPresentation(handle.save());
};

const refOf = (handle: PresentationHandle, slide: number, text: string) => {
  const entry = listShapes(handle.snapshot().slides[slide - 1]).find(({ shape }) =>
    shapeText(shape).includes(text),
  );
  if (!entry) throw new Error(`no element with ${text}`);
  return entry.ref;
};

const apply = (handle: PresentationHandle, edits: SlideEdit[]) => {
  const { edits: compiled } = compileSlideEdits(handle.snapshot(), edits);
  handle.acceptProposal(handle.propose('agent', null, compiled).id);
};

const failure = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof SlideEditError) return { code: error.code, index: error.index };
    throw error;
  }
  return undefined;
};

describe('buildDeck', () => {
  it('writes every slide with its title, text and notes', () => {
    const { slides } = deck().snapshot();

    expect(slides).toHaveLength(3);
    expect(slides.map((slide) => slide.title ?? shapeText(slide.shapes[0]))).toEqual([
      '经营回顾',
      '要点',
      '动作',
    ]);
    expect(shapeText(slides[1].shapes[1])).toBe('收入同比增长 23%\n华东贡献 45%');
    expect(slides[2].notes).toBe('讲慢一点');
  });

  it('leaves no single character on the last line of a title', () => {
    const [cover] = deck([{ layout: 'cover', title: '团队周会改为异步协作' }]).snapshot().slides;
    const size = cover.shapes[0].textStories[0].paragraphs[0].runs[0].style.fontSizePt!;

    expect(size * 10).toBeLessThan(500);
    expect(size).toBeGreaterThan(40);
  });

  it('keeps every element inside the slide on every layout', () => {
    const items = Array.from({ length: 4 }, (_, index) => ({
      text: '这里是一段比较长的说明文字，用来检查排版会不会超出页面边界。',
      title: `第 ${index + 1} 项`,
      value: '+23.5%',
    }));
    const handle = deck(
      (
        ['cover', 'bullets', 'cards', 'metrics', 'timeline', 'quote', 'section', 'closing'] as const
      ).map((layout) => ({
        items,
        layout,
        title: layout,
      })),
    );
    const { heightEmu, slides, widthEmu } = handle.snapshot();

    for (const { shape } of slides.flatMap(listShapes)) {
      expect(shape.x + shape.width).toBeLessThanOrEqual(widthEmu);
      expect(shape.y + shape.height).toBeLessThanOrEqual(heightEmu);
    }
  });
});

describe('resolveDeckTheme', () => {
  it.each(['#FFE600', '#111111', '#2F5BFF', '#F5F5F5', '#FF6A2B'])(
    'keeps text readable on every fill made from %s',
    (accentColor) => {
      for (const theme of ['light', 'dark'] as const) {
        const colors = resolveDeckTheme({ accentColor, theme });
        expect(contrast(colors.text, colors.surface)).toBeGreaterThan(4.5);
        expect(contrast(colors.text, colors.accentSoft)).toBeGreaterThan(4.5);
        expect(contrast(colors.textMuted, colors.surface)).toBeGreaterThan(4.5);
        expect(contrast(colors.accent, colors.background)).toBeGreaterThan(3);
        expect(contrast(colors.onAccent, colors.accent)).toBeGreaterThan(3);
        expect(contrast(colors.onDeep, colors.accentDeep)).toBeGreaterThan(4.5);
      }
    },
  );
});

describe('describeDeck', () => {
  it('prints refs the edits accept and names the slides it left out', () => {
    const handle = deck();
    const text = describeDeck(handle.snapshot());

    expect(text).toContain(refOf(handle, 2, '华东贡献'));
    expect(text).toContain('Notes:\n    讲慢一点');
    expect(describeDeck(handle.snapshot(), { maxChars: 120 })).toContain('Not shown for length');
    expect(describeDeck(handle.snapshot(), { slides: [2] })).not.toContain('经营回顾');
  });
});

describe('crowded slides', () => {
  it.each(['cards', 'metrics', 'timeline', 'quote', 'bullets'] as const)(
    'lays out %s with as many items as the tool allows',
    (layout) => {
      const items = Array.from({ length: MAX_SLIDE_ITEMS }, (_, index) => ({
        text: `text ${index}`,
        title: `title ${index}`,
        value: `${index}%`,
      }));
      expect(deck([{ items, layout, title: 'A' }]).snapshot().slides).toHaveLength(1);
    },
  );
});

describe('compileSlideEdits', () => {
  it('adds bullets that show in every viewer, lined up with the deck', () => {
    const handle = deck();
    const slide = slideRef(handle.snapshot().slides[2]);
    apply(handle, [
      {
        bullets: true,
        height: 100,
        op: 'addTextBox',
        slide,
        text: 'a\nb',
        width: 300,
        x: 64,
        y: 100,
      },
    ]);

    const box = handle.snapshot().slides[2].shapes.at(-1)!;
    expect(shapeText(box)).toBe('•  a\n•  b');
    expect(box.textInsets?.left).toBe(0);
  });

  it('replaces text in place and keeps its formatting', () => {
    const handle = deck();
    const shape = refOf(handle, 3, '发布');
    const style = () =>
      listShapes(handle.snapshot().slides[2]).find((item) => item.ref === shape)!.shape
        .textStories[0].paragraphs[0].runs[0].style;
    const before = style();

    apply(handle, [{ find: '发布', op: 'replaceText', replace: '上线', shape }]);

    expect(
      shapeText(listShapes(handle.snapshot().slides[2]).find((s) => s.ref === shape)!.shape),
    ).toBe('上线');
    expect(style()).toEqual(before);
  });

  it('applies several edits to one element in order', () => {
    const handle = deck();
    const shape = refOf(handle, 2, '收入同比');

    apply(handle, [
      { find: '23%', op: 'replaceText', replace: '31 个百分点', shape },
      { find: '45%', op: 'replaceText', replace: '52%', shape },
      { op: 'formatText', bold: true, find: '52%', shape },
    ]);

    const text = shapeText(handle.snapshot().slides[1].shapes[1]);
    expect(text).toBe('收入同比增长 31 个百分点\n华东贡献 52%');
  });

  it('keeps the earlier moves of one element in the same batch', () => {
    const handle = deck();
    const shape = refOf(handle, 2, '收入同比');

    apply(handle, [
      { op: 'moveShape', shape, width: 300 },
      { op: 'moveShape', shape, x: 50 },
      { op: 'moveShape', shape, y: 75 },
    ]);

    const target = handle.snapshot().slides[1].shapes[1];
    expect(shapeRect(target)).toMatchObject({ width: toEmu(300), x: toEmu(50), y: toEmu(75) });
  });

  it('changes the number of paragraphs with setText', () => {
    const handle = deck();
    const shape = refOf(handle, 2, '收入同比');

    apply(handle, [{ op: 'setText', shape, text: '一\n二\n三' }]);

    expect(shapeText(handle.snapshot().slides[1].shapes[1])).toBe('一\n二\n三');
  });

  it('fills a slide added by the same batch', () => {
    const handle = deck();
    const first = slideRef(handle.snapshot().slides[0]);

    apply(handle, [
      { after: first, op: 'addSlide', ref: 'risk' },
      { height: 60, op: 'addTextBox', slide: 'risk', text: '风险\n应对', width: 400, x: 64, y: 40 },
      { fill: '#112233', op: 'setBackground', slide: 'risk' },
    ]);

    const { slides } = handle.snapshot();
    expect(slides).toHaveLength(4);
    // Behind a cover, but without its artwork.
    expect(slides[1].layoutPartPath).toBe(LAYOUT_PATHS.titleOnly);
    expect(shapeText(slides[1].shapes[0])).toBe('风险\n应对');
  });

  it('reports a new slide as one change, whatever is put on it', () => {
    const { changes } = compileSlideEdits(deck().snapshot(), [
      { op: 'addSlide', ref: 'risk' },
      { height: 60, op: 'addTextBox', slide: 'risk', text: '风险\n应对', width: 400, x: 64, y: 40 },
      { fill: '#112233', height: 90, op: 'addShape', slide: 'risk', width: 90, x: 64, y: 140 },
      { height: 60, op: 'addTextBox', slide: 'risk', text: '01', width: 80, x: 64, y: 140 },
      { height: 60, op: 'addTextBox', slide: 'risk', text: '参与度下降', width: 80, x: 64, y: 240 },
      { op: 'setNotes', slide: 'risk', text: '备注' },
    ]);

    expect(changes).toEqual([{ after: '风险 应对 · 参与度下降', kind: 'addSlide', slide: null }]);
  });

  it('refuses an edit whose target changed, and keeps edits elsewhere valid', () => {
    const handle = deck();
    const snapshot = handle.snapshot();
    const edited = refOf(handle, 3, '两地同时发布');
    const other = refOf(handle, 3, '七天内回访');
    const [pending, untouched] = withExpectations(snapshot, [
      { op: 'setText', shape: edited, text: '代理写的' },
      { op: 'setText', shape: other, text: '三天内回访' },
    ]);

    apply(handle, [{ find: '两地', op: 'replaceText', replace: '三地', shape: edited }]);

    expect(failure(() => compileSlideEdits(handle.snapshot(), [pending]))).toEqual({
      code: 'stale',
      index: 0,
    });
    expect(failure(() => compileSlideEdits(handle.snapshot(), [untouched]))).toBeUndefined();
  });

  it('still finds its targets after slides move and the file is saved again', () => {
    const handle = deck();
    const shape = refOf(handle, 3, '七天内回访');
    const pending = withExpectations(handle.snapshot(), [
      { op: 'setText', shape, text: '三天内回访' },
    ]);

    const { slides } = handle.snapshot();
    handle.moveSlide(slides[2].id, 0);
    const reopened = openPresentation(handle.save());
    apply(reopened, pending);

    expect(findSlide(reopened.snapshot(), shape.split('/')[0])?.index).toBe(0);
    expect(refOf(reopened, 1, '三天内回访')).toBe(shape);
  });

  it('reports a deleted target as stale and a made-up one as invalid', () => {
    const handle = deck();
    const { slides } = handle.snapshot();
    const slide = slideRef(slides[1]);
    const shape = refOf(handle, 2, '收入同比');
    handle.deleteSlide(slides[1].id);

    const run = (edit: SlideEdit) =>
      failure(() => compileSlideEdits(handle.snapshot(), [edit]))?.code;
    expect(run({ op: 'deleteSlide', slide })).toBe('stale');
    expect(run({ op: 'setText', shape, text: 'x' })).toBe('stale');
    expect(run({ op: 'deleteSlide', slide: 'page-2' })).toBe('invalid');
    expect(run({ fill: 'red', op: 'setBackground', slide: slideRef(slides[0]) })).toBe('invalid');
  });

  it('asks for more context when the text to replace is ambiguous', () => {
    const handle = deck();
    const shape = refOf(handle, 2, '收入同比');

    expect(
      failure(() =>
        compileSlideEdits(handle.snapshot(), [
          { find: '%', op: 'replaceText', replace: '', shape },
        ]),
      )?.code,
    ).toBe('invalid');
  });
});
