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

describe('drawing edits', () => {
  /** Apply, save, reopen: what the file keeps, not what the session holds. */
  const saved = (edits: SlideEdit[]) => {
    const handle = deck();
    apply(handle, edits);
    const slide = openPresentation(handle.save()).snapshot().slides.at(-1)!;
    return { shapes: listShapes(slide).map(({ shape }) => shape), slide };
  };

  it('outlines, rounds and connects shapes', () => {
    const { shapes } = saved([
      { op: 'addSlide', ref: 'p' },
      {
        cornerRadius: 12,
        dash: 'dash',
        fill: '#101010',
        height: 60,
        op: 'addShape',
        slide: 'p',
        stroke: '#ff8800',
        strokeWidth: 2,
        width: 200,
        x: 50,
        y: 150,
      },
      {
        arrowSize: 'large',
        endArrow: 'triangle',
        line: 'elbow',
        op: 'addLine',
        slide: 'p',
        stroke: '#00aa55',
        x: 250,
        x2: 400,
        y: 180,
        y2: 260,
      },
    ]);
    const box = shapes.find((shape) => shape.geometry === 'roundRect')!;
    expect(box.adjustValues.adj).toBeCloseTo(0.2);
    expect(box.outline).toMatchObject({ style: 'dash', width: toEmu(2) });
    expect(box.resolvedOutlineColor?.toLowerCase()).toContain('ff8800');
    const line = shapes.find((shape) => shape.geometry === 'bentConnector3')!;
    expect(shapeRect(line)).toEqual({
      height: toEmu(80),
      width: toEmu(150),
      x: toEmu(250),
      y: toEmu(180),
    });
    expect(line.outline?.tailEnd).toMatchObject({ length: 'lg', type: 'triangle', width: 'lg' });
  });

  it('changes elements the same batch added', () => {
    const at = { height: 40, width: 200, x: 50 };
    const { shapes } = saved([
      { op: 'addSlide', ref: 'p' },
      { ...at, fontSize: 20, op: 'addTextBox', ref: 'title', slide: 'p', text: '旧标题', y: 150 },
      {
        ...at,
        fill: '#222222',
        geometry: 'roundRect',
        op: 'addShape',
        ref: 'card',
        slide: 'p',
        y: 150,
      },
      { op: 'replaceText', find: '旧', replace: '新', shape: 'title' },
      { bold: true, find: '标题', op: 'formatText', shape: 'title' },
      { op: 'moveShape', shape: 'title', y: 300 },
      { op: 'fillShape', fill: '#333333', shape: 'card' },
      { cornerRadius: 20, op: 'adjustShape', shape: 'card' },
      { op: 'strokeShape', shape: 'card', stroke: '#ffffff' },
      { op: 'orderShape', order: 'back', shape: 'card' },
    ]);
    const title = shapes.find((shape) => shapeText(shape) === '新标题')!;
    expect(shapeRect(title).y).toBe(toEmu(300));
    expect(title.textStories[0].paragraphs[0].runs.at(-1)?.style.bold).toBe(true);
    const card = shapes.find((shape) => shape.geometry === 'roundRect')!;
    expect(card.adjustValues.adj).toBeCloseTo(0.5);
    expect(card.fill?.color?.rgb).toContain('333333');
    expect(shapes.indexOf(card)).toBeLessThan(shapes.indexOf(title));
  });

  it('writes text whose parts look different', () => {
    const { shapes } = saved([
      { op: 'addSlide', ref: 'p' },
      {
        color: '#ffffff',
        fontSize: 24,
        height: 90,
        op: 'addTextBox',
        runs: [
          { text: '从' },
          { bold: true, color: '#ff8800', letterSpacing: 2, text: '人找事' },
          { text: '\n到' },
          { script: 'super', strike: true, text: '事找人' },
        ],
        slide: 'p',
        width: 400,
        x: 50,
        y: 150,
      },
    ]);
    const { paragraphs } = shapes.find((shape) => shapeText(shape).includes('人找事'))!
      .textStories[0];
    expect(paragraphs.map(({ runs }) => runs.map((run) => run.text))).toEqual([
      ['从', '人找事'],
      ['到', '事找人'],
    ]);
    expect(paragraphs[0].runs[1].style).toMatchObject({
      bold: true,
      color: '#FF8800',
      fontSizePt: 24,
      spacingPt: 2,
    });
    expect(paragraphs[1].runs[1].style).toMatchObject({ baselinePct: 30, strike: 'sngStrike' });
  });

  it('sets a gradient background and another layout, and prints both', () => {
    const handle = deck();
    apply(handle, [
      { op: 'addSlide', ref: 'p' },
      { gradient: { angle: 90, colors: ['#000000', '#113322'] }, op: 'setBackground', slide: 'p' },
      { layout: LAYOUT_PATHS.titleOnly, op: 'setLayout', slide: 'p' },
    ]);
    const next = openPresentation(handle.save());
    const text = describeDeck(next.snapshot(), { layouts: next.layouts(), slides: [4] });
    expect(text).toContain('Background: gradient #000000 → #113322');
    expect(text).toContain(`Layout: ${LAYOUT_PATHS.titleOnly}`);
  });

  it('refuses what the shape or the value cannot carry', () => {
    const at = { height: 40, slide: 'p', width: 200, x: 50, y: 150 };
    const refused = (edit: SlideEdit) =>
      failure(() =>
        compileSlideEdits(deck().snapshot(), [
          { op: 'addSlide', ref: 'p' },
          { ...at, op: 'addShape', ref: 'box' },
          edit,
        ]),
      );
    const expected = { code: 'invalid', index: 2 };
    expect(refused({ cornerRadius: 8, op: 'adjustShape', shape: 'box' })).toEqual(expected);
    expect(refused({ op: 'strokeShape', shape: 'box' })).toEqual(expected);
    expect(refused({ op: 'setText', shape: 'box', text: 'x' })).toEqual(expected);
    expect(refused({ ...at, op: 'addShape', ref: 'box' })).toEqual(expected);
    expect(refused({ op: 'addLine', slide: 'p', x: 1, x2: 1, y: 1, y2: 1 })).toEqual(expected);
    expect(refused({ op: 'setBackground', slide: 'p' })).toEqual(expected);
  });

  it('refuses an outline the user changed after the edit was written', () => {
    const handle = deck();
    apply(handle, [
      { op: 'addSlide', ref: 'p' },
      { height: 40, op: 'addShape', slide: 'p', stroke: '#ff0000', width: 200, x: 50, y: 150 },
    ]);
    const next = openPresentation(handle.save());
    const shape = listShapes(next.snapshot().slides[3]).at(-1)!.ref;
    const edits = withExpectations(next.snapshot(), [
      { op: 'strokeShape', shape, stroke: '#00ff00' },
    ]);
    expect(failure(() => compileSlideEdits(next.snapshot(), edits))).toBeUndefined();
    apply(next, [{ op: 'strokeShape', shape, stroke: '#0000ff' }]);
    expect(failure(() => compileSlideEdits(next.snapshot(), edits))).toEqual({
      code: 'stale',
      index: 0,
    });
  });
});
