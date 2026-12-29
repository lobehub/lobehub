// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BRIEF_SURFACE_MAX_BYTES,
  briefSurfaceMetadata,
  findRunBriefSurface,
  isNoChangeBrief,
  readRunBriefSurface,
  validateBriefSurface,
} from './surface';

const draw = (components: Record<string, unknown>[], surfaceId = 'rate') => [
  { updateComponents: { components, surfaceId }, version: '1.0' },
];

const trend = (surfaceId?: string) =>
  draw(
    [
      { children: ['now', 'line'], component: 'Column', id: 'root' },
      { caption: '线 2%', component: 'Stat', id: 'now', label: '失败率', value: '4.2%' },
      {
        component: 'LineChart',
        data: [
          { x: '0 点', y: 1.1 },
          { x: '6 点', y: 1.6 },
          { x: '12 点', y: 4.2 },
        ],
        format: 'percent',
        id: 'line',
      },
    ],
    surfaceId,
  );

const errorsOf = async (operations: unknown) => {
  const result = await validateBriefSurface(operations);
  return result.ok ? [] : result.errors;
};

describe('validateBriefSurface', () => {
  it('returns the record a Channel message would store', async () => {
    const result = await validateBriefSurface(trend());

    expect(result).toMatchObject({
      ok: true,
      surface: {
        catalogId: expect.any(String),
        fallback: expect.any(String),
        operations: expect.any(Array),
        surfaceId: 'rate',
        version: '1.0',
      },
    });
  });

  it('hands back what the card validator found', async () => {
    const errors = await errorsOf(draw([{ component: 'Map', id: 'root' }]));
    expect(errors.join('\n')).toMatch(/Unknown component "Map"/);
  });

  it.each([
    [
      'a button',
      [
        { children: ['go'], component: 'Column', id: 'root' },
        {
          action: { event: { name: 'retry' } },
          child: 'label',
          component: 'Button',
          id: 'go',
        },
        { component: 'Text', id: 'label', text: 'Retry' },
      ],
      'remove Button (go)',
    ],
    [
      'an input',
      [{ component: 'TextField', id: 'root', label: 'Reason', value: '' }],
      'remove TextField (root)',
    ],
    [
      'a tappable card',
      [
        { action: { event: { name: 'open' } }, child: 'text', component: 'Card', id: 'root' },
        { component: 'Text', id: 'text', text: 'Failure rate' },
      ],
      'remove the event action of Card (root)',
    ],
  ])('refuses %s', async (_name, components, error) => {
    expect((await errorsOf(draw(components))).join('\n')).toContain(error);
  });

  it('keeps a link, which needs no answer', async () => {
    expect(
      await errorsOf(
        draw([{ component: 'Link', href: 'https://lobehub.com', id: 'root', text: 'Report' }]),
      ),
    ).toEqual([]);
  });

  // The Channel limit is 64 KB, so only the brief's own limit can refuse this one. Chinese text
  // counts by bytes: this is under 16 K characters.
  it('refuses a card over 16 KB', async () => {
    const text = '失'.repeat(BRIEF_SURFACE_MAX_BYTES / 2);
    expect(await errorsOf(draw([{ component: 'Text', id: 'root', text }]))).toEqual([
      'A brief card must stay under 16 KB',
    ]);
  });
});

describe('cards of a run', () => {
  const surfaceOf = async (operations: unknown) => {
    const result = await validateBriefSurface(operations);
    if (!result.ok) throw new Error(result.errors.join('\n'));
    return result.surface;
  };
  const messagesWith = (...states: unknown[]) => ({
    listToolStatesByOperationId: vi.fn().mockResolvedValue(states),
  });
  const run = { operationId: 'op-1', topicId: 'tpc-1' };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('takes the card drawn last', async () => {
    const messages = messagesWith(
      { surface: await surfaceOf(trend('first')) },
      { surface: await surfaceOf(trend('second')) },
      undefined,
    );

    expect(await findRunBriefSurface(messages, run)).toMatchObject({ surfaceId: 'second' });
    expect(messages.listToolStatesByOperationId).toHaveBeenCalledWith({
      apiName: 'renderUI',
      identifier: 'lobe-a2ui',
      ...run,
    });
  });

  it('takes the named card in its latest drawing', async () => {
    const redrawn = draw([{ component: 'Text', id: 'root', text: 'Redrawn' }], 'first');
    const messages = messagesWith(
      { surface: await surfaceOf(trend('first')) },
      { surface: await surfaceOf(redrawn) },
      { surface: await surfaceOf(trend('second')) },
    );

    const result = await readRunBriefSurface(messages, { ...run, surfaceId: 'first' });
    expect(JSON.stringify(result)).toContain('Redrawn');
  });

  it('is empty for a run that drew nothing', async () => {
    expect(await readRunBriefSurface(messagesWith(), run)).toBeUndefined();
    expect(await findRunBriefSurface(messagesWith(), run)).toBeUndefined();
  });

  it('leaves out a card a brief cannot show, and a failed read, after the run', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const form = {
      operations: draw([{ component: 'TextField', id: 'root', label: 'Reason', value: '' }]),
      surfaceId: 'rate',
    };
    expect(await findRunBriefSurface(messagesWith({ surface: form }), run)).toBeUndefined();
    expect(
      await findRunBriefSurface(
        { listToolStatesByOperationId: vi.fn().mockRejectedValue(new Error('db down')) },
        run,
      ),
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('noChange', () => {
  it('is for reports only', () => {
    expect(isNoChangeBrief('result', true)).toBe(true);
    expect(isNoChangeBrief('insight', true)).toBe(true);
    expect(isNoChangeBrief('decision', true)).toBe(false);
    expect(isNoChangeBrief('result')).toBe(false);
  });

  it('never goes with a card', () => {
    const surface = { surfaceId: 'rate' } as never;
    expect(briefSurfaceMetadata(true, surface)).toEqual({ noChange: true });
    expect(briefSurfaceMetadata(false, surface)).toEqual({ surface });
    expect(briefSurfaceMetadata(false)).toEqual({});
  });
});
