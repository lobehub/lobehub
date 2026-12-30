import { describe, expect, it } from 'vitest';

import { LOADING_FLAT } from '@/const/message';

import { isMcpAppTool, registerViewTool } from '../toolRenderRules';
import {
  countAssistantLlmCalls,
  hasRenderableFinalAnswer,
  liftViewSegments,
  resolveWorkflowExpandLevel,
  shouldFoldProcess,
  splitProcessForFold,
} from './segments';

const a = (id: string, content = 'answer') => ({
  block: { content, id } as any,
  kind: 'answer' as const,
});
const tools = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `tool-${index}` }) as any);
const w = (id: string, toolCount = 0) => ({
  blocks: [{ id, tools: toolCount > 0 ? tools(toolCount) : undefined } as any],
  kind: 'workflow' as const,
});

describe('countAssistantLlmCalls', () => {
  it('counts assistant blocks without counting tool calls', () => {
    const segments = [w('b1', 2), a('b2'), w('b3', 1)];

    expect(countAssistantLlmCalls(segments)).toBe(3);
  });

  it('does not double-count a mixed block split into answer and workflow segments', () => {
    const segments = [a('mixed-block'), w('mixed-block', 2), w('next-block', 1)];

    expect(countAssistantLlmCalls(segments)).toBe(2);
  });
});

describe('hasRenderableFinalAnswer', () => {
  it('ignores empty settled answer placeholders', () => {
    expect(hasRenderableFinalAnswer([a('empty', '')])).toBe(false);
    expect(hasRenderableFinalAnswer([a('loading', LOADING_FLAT)])).toBe(false);
  });

  it('detects an answer segment that will render visible content', () => {
    expect(hasRenderableFinalAnswer([w('t1'), a('final', 'Done.')])).toBe(true);
    expect(
      hasRenderableFinalAnswer([
        {
          block: { content: '', error: { message: 'failed' }, id: 'error-answer' } as any,
          kind: 'answer',
        },
      ]),
    ).toBe(true);
  });

  it('counts a reasoning-only answer whose text the list read omitted', () => {
    expect(
      hasRenderableFinalAnswer([
        {
          block: {
            content: '',
            id: 'reasoning-answer',
            reasoning: { contentOmitted: true, duration: 1200 },
          } as any,
          kind: 'answer',
        },
      ]),
    ).toBe(true);
  });
});

describe('shouldFoldProcess', () => {
  it.each([undefined, { images: [{ url: 'https://x/image.png' }] }])(
    'keeps Codex image outputs visible, including upload failures',
    (state) => {
      const output = {
        id: 'image',
        apiName: 'image_output',
        identifier: 'codex',
        result: { state },
      };
      expect(
        shouldFoldProcess({
          enabled: true,
          hasFinalAnswer: true,
          isGenerating: false,
          isLatestItem: true,
          operationEnded: true,
          processSegments: [
            w('commands', 2),
            {
              kind: 'workflow',
              blocks: [{ id: 'image', tools: [output] } as any],
              standalone: true,
            },
          ],
        }),
      ).toBe(false);
    },
  );
  const proc = [w('t1')];

  it('folds a turn whose registered view is lifted out instead of holding the fold open', () => {
    registerViewTool('view-tool', ['open']);
    const view = {
      apiName: 'open',
      id: 'card',
      identifier: 'view-tool',
      result: { content: 'ok', id: 'card-r', state: {} },
    };
    const segment = { blocks: [{ id: 'card', tools: [view] } as any], kind: 'workflow' as const };

    expect(
      shouldFoldProcess({
        enabled: true,
        isGenerating: false,
        operationEnded: true,
        processSegments: [segment],
      }),
    ).toBe(true);
    expect(splitProcessForFold([segment]).liftedSegments).toEqual([segment]);
  });

  it('knows a turn that said nothing after its view, where the text leads into it', () => {
    registerViewTool('view-tool', ['open']);
    const view = {
      apiName: 'open',
      id: 'card',
      identifier: 'view-tool',
      result: { content: 'ok', id: 'card-r', state: {} },
    };
    const segment = { blocks: [{ id: 'card', tools: [view] } as any], kind: 'workflow' as const };

    expect(splitProcessForFold([a('lead'), segment]).endsOnView).toBe(true);
    expect(splitProcessForFold([a('lead'), segment, a('end')]).endsOnView).toBe(false);
    expect(splitProcessForFold([segment]).endsOnView).toBe(false);
  });

  it('folds a finished turn whose process only READ an image', () => {
    const readImage = {
      apiName: 'Read',
      id: 'read-image',
      identifier: 'claude-code',
      result: { content: 'ok', id: 'r', state: { images: [{ url: 'https://x/a.png' }] } },
    };
    expect(
      shouldFoldProcess({
        enabled: true,
        hasFinalAnswer: true,
        isGenerating: false,
        isLatestItem: true,
        operationEnded: true,
        processSegments: [
          w('commands', 2),
          {
            kind: 'workflow',
            blocks: [{ id: 'read-image', tools: [readImage] } as any],
            standalone: true,
          },
        ],
      }),
    ).toBe(true);
  });

  it('folds a finished, non-latest turn that has a workflow when enabled', () => {
    expect(
      shouldFoldProcess({
        enabled: true,
        isGenerating: false,
        operationEnded: true,
        processSegments: proc,
      }),
    ).toBe(true);
  });

  it('never folds when the lab flag is disabled', () => {
    expect(
      shouldFoldProcess({
        enabled: false,
        isGenerating: false,
        operationEnded: true,
        processSegments: proc,
      }),
    ).toBe(false);
    expect(
      shouldFoldProcess({ isGenerating: false, operationEnded: true, processSegments: proc }),
    ).toBe(false);
  });

  it('never folds before the operation has ended', () => {
    expect(
      shouldFoldProcess({
        enabled: true,
        hasFinalAnswer: true,
        isGenerating: false,
        isLatestItem: true,
        operationEnded: false,
        processSegments: proc,
      }),
    ).toBe(false);
  });

  it('folds a finished latest turn once a final answer is visible', () => {
    expect(
      shouldFoldProcess({
        enabled: true,
        hasFinalAnswer: true,
        isGenerating: false,
        isLatestItem: true,
        operationEnded: true,
        processSegments: proc,
      }),
    ).toBe(true);
  });

  it('keeps a latest tool-only turn expanded when no final answer is visible', () => {
    expect(
      shouldFoldProcess({
        enabled: true,
        hasFinalAnswer: false,
        isGenerating: false,
        isLatestItem: true,
        operationEnded: true,
        processSegments: proc,
      }),
    ).toBe(false);
  });

  it('never folds while generating', () => {
    expect(
      shouldFoldProcess({
        enabled: true,
        isGenerating: true,
        operationEnded: true,
        processSegments: proc,
      }),
    ).toBe(false);
  });

  it('folds a finished turn whose process carries an MCP App view', () => {
    const appTool = {
      apiName: 'get_weather',
      id: 'app',
      identifier: 'weather-demo',
      result: {
        content: 'ok',
        id: 'r',
        state: { content: [], mcpApp: { resourceUri: 'ui://weather/view' } },
      },
    };
    expect(
      shouldFoldProcess({
        enabled: true,
        hasFinalAnswer: true,
        isGenerating: false,
        isLatestItem: true,
        operationEnded: true,
        processSegments: [{ blocks: [{ id: 'app', tools: [appTool] } as any], kind: 'workflow' }],
      }),
    ).toBe(true);
  });

  it('does not fold when the process has no workflow (e.g. pure prose)', () => {
    expect(
      shouldFoldProcess({
        enabled: true,
        isGenerating: false,
        operationEnded: true,
        processSegments: [a('p1')],
      }),
    ).toBe(false);
  });
});

describe('resolveWorkflowExpandLevel', () => {
  it('uses the setting when no override is given', () => {
    expect(resolveWorkflowExpandLevel(undefined, 'collapsed')).toEqual({ streaming: 'collapsed' });
  });

  it('lets an explicit streaming override win over the setting', () => {
    expect(resolveWorkflowExpandLevel({ streaming: 'full' }, 'collapsed')).toEqual({
      streaming: 'full',
    });
  });

  it('expands a string override into both phases and still wins', () => {
    expect(resolveWorkflowExpandLevel('full', 'collapsed')).toEqual({
      completion: 'full',
      streaming: 'full',
    });
  });

  it('keeps a completion-only override and fills streaming from the setting', () => {
    expect(resolveWorkflowExpandLevel({ completion: 'full' }, 'semi')).toEqual({
      completion: 'full',
      streaming: 'semi',
    });
  });
});

describe('liftViewSegments', () => {
  const mcpView = (id: string) => ({
    apiName: 'get_weather',
    id,
    identifier: 'weather-demo',
    result: {
      content: 'ok',
      id: `${id}-r`,
      state: { content: [], mcpApp: { resourceUri: 'ui://weather/view' } },
    },
  });
  const plain = (id: string) => ({
    apiName: 'search_city',
    id,
    identifier: 'weather-demo',
    result: { content: 'ok', id: `${id}-r` },
  });

  it('keeps the MCP App view out of a multi-step fold and leaves the other steps folded', () => {
    const steps = {
      blocks: [{ id: 's1', tools: [plain('a'), plain('b')] } as any],
      kind: 'workflow' as const,
    };
    const view = {
      blocks: [{ id: 's2', tools: [mcpView('c')] } as any],
      kind: 'workflow' as const,
      standalone: true,
    };
    const prose = {
      block: { content: 'Checking.', id: 's1-prose' } as any,
      kind: 'answer' as const,
    };

    const { folded, lifted } = liftViewSegments([steps, prose, view], isMcpAppTool);

    expect(folded).toEqual([steps, { ...prose, block: { ...prose.block, content: '' } }]);
    expect(lifted).toEqual([
      {
        blocks: [{ content: 'Checking.', id: 's1-prose', renderKey: 's1-prose.lead' }],
        kind: 'workflow',
        standalone: true,
      },
      view,
    ]);
  });

  it('lifts the sentence that introduces a view with it and leaves its step folded', () => {
    const step = {
      content: 'Here is your weather card.',
      id: 's1',
      reasoning: { content: 'Thinking.' },
      tools: [plain('a')],
    } as any;
    const view = {
      blocks: [{ id: 's2', tools: [mcpView('b')] } as any],
      kind: 'workflow' as const,
    };

    const { folded, lifted } = liftViewSegments(
      [{ blocks: [step], kind: 'workflow' }, view],
      isMcpAppTool,
    );

    expect(folded).toEqual([{ blocks: [{ ...step, content: '' }], kind: 'workflow' }]);
    expect(lifted[0]).toMatchObject({
      blocks: [{ content: 'Here is your weather card.', reasoning: undefined, tools: undefined }],
      standalone: true,
    });
    expect(lifted[1]).toBe(view);
  });

  it('takes no introduction when the view step says its own', () => {
    const prose = { block: { content: 'Checking.', id: 'p' } as any, kind: 'answer' as const };
    const view = {
      blocks: [{ content: 'Here it is.', id: 's1', tools: [mcpView('a')] } as any],
      kind: 'workflow' as const,
    };

    expect(liftViewSegments([prose, view], isMcpAppTool)).toEqual({
      folded: [prose],
      lifted: [view],
    });
  });

  it('does not reach past an earlier view for the next one', () => {
    const earlier = { block: { content: 'Earlier.', id: 'p0' } as any, kind: 'answer' as const };
    const prose = { block: { content: 'First.', id: 'p' } as any, kind: 'answer' as const };
    const first = {
      blocks: [{ id: 's1', tools: [mcpView('a')] } as any],
      kind: 'workflow' as const,
    };
    const steps = { blocks: [{ id: 's2', tools: [plain('b')] } as any], kind: 'workflow' as const };
    const second = {
      blocks: [{ id: 's3', tools: [mcpView('c')] } as any],
      kind: 'workflow' as const,
    };

    const { lifted } = liftViewSegments([earlier, prose, first, steps, second], isMcpAppTool);

    expect(lifted.map((s) => (s.kind === 'workflow' ? s.blocks[0]!.id : s.block.id))).toEqual([
      'p',
      's1',
      's3',
    ]);
  });

  it("lifts a lone view out of the segment it shares with the answer's reasoning", () => {
    const view = { id: 's1', tools: [mcpView('a')] } as any;
    const reasoning = { content: '', id: 's2', reasoning: { content: 'Thinking.' } } as any;
    const shared = { blocks: [view, reasoning], kind: 'workflow' as const };

    expect(liftViewSegments([shared], isMcpAppTool)).toEqual({
      folded: [{ blocks: [reasoning], kind: 'workflow' }],
      lifted: [{ blocks: [view], kind: 'workflow' }],
    });
  });

  it('does not lift a segment that mixes a view with ordinary tools', () => {
    const mixed = {
      blocks: [{ id: 's1', tools: [plain('a'), mcpView('b')] } as any],
      kind: 'workflow' as const,
    };

    expect(liftViewSegments([mixed], isMcpAppTool)).toEqual({ folded: [mixed], lifted: [] });
  });

  it('does not lift a tool from an MCP server without a view', () => {
    const noView = {
      blocks: [{ id: 's1', tools: [plain('a')] } as any],
      kind: 'workflow' as const,
    };

    expect(liftViewSegments([noView], isMcpAppTool)).toEqual({ folded: [noView], lifted: [] });
  });
});
