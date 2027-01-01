import { describe, expect, it } from 'vitest';

import type { AssistantContentBlock } from '@/types/index';

import {
  buildChainView,
  buildChainViews,
  getChainDurationsMs,
  isWorkflowSegmentChromeComplete,
  shouldInlineWorkflowSegment,
} from './groupChain';
import { isCollapsibleWorkflowSegment } from './renderChainSegment';

const blk = (id: string) => ({ content: '', id }) as AssistantContentBlock;

describe('getChainDurationsMs', () => {
  it('ends an interrupted turn at the steer that interrupted it', () => {
    const dbMessages = [
      { createdAt: 1000, id: 'a1' },
      { createdAt: 15_000, id: 'steer-1' },
      { createdAt: 15_100, id: 'b1' },
      { createdAt: 20_000, id: 'b2' },
    ];

    expect(
      getChainDurationsMs(dbMessages, [
        { blocks: [blk('a1')], id: 'a1' },
        { blocks: [blk('b1'), blk('b2')], id: 'g2', steerUserId: 'steer-1' },
      ]),
    ).toEqual([14_000, 4900]);
  });

  it('keeps the step span for the last or only turn', () => {
    const dbMessages = [
      { createdAt: 1000, id: 'a1' },
      { createdAt: 4000, id: 'a2' },
    ];

    expect(getChainDurationsMs(dbMessages, [{ blocks: [blk('a1'), blk('a2')], id: 'g1' }])).toEqual(
      [3000],
    );
    expect(getChainDurationsMs(dbMessages, [{ blocks: [blk('a1')], id: 'g1' }])).toEqual([0]);
  });

  it('falls back to the step span when the steer row is not loaded', () => {
    const dbMessages = [
      { createdAt: 1000, id: 'a1' },
      { createdAt: 2500, id: 'a2' },
      { createdAt: 9000, id: 'b1' },
    ];

    expect(
      getChainDurationsMs(dbMessages, [
        { blocks: [blk('a1'), blk('a2')], id: 'g1' },
        { blocks: [blk('b1')], id: 'g2', steerUserId: 'missing' },
      ]),
    ).toEqual([1500, 0]);
  });
});

describe('buildChainView task-completion notices', () => {
  const tool = (id: string) => ({
    apiName: 'Bash',
    arguments: '{}',
    id,
    identifier: 'claude-code',
    type: 'default' as const,
  });
  const signal = (sourceToolCallId: string) => ({
    signal: { sourceToolCallId, sourceToolName: 'Agent', type: 'task-completion' },
  });

  it('marks each wake-up step once, on its first rendered projection', () => {
    const view = buildChainView(
      {
        blocks: [
          { content: '', id: 'run', tools: [tool('a'), tool('b')] },
          {
            content: 'The first subagent is back. Its findings hold up after a spot-check.',
            id: 'wake',
            metadata: signal('a'),
            tools: [tool('c')],
          },
          { content: 'B is done, one to go', id: 'done', metadata: signal('b') },
          { content: '', id: 'wake2', metadata: signal('x'), tools: [tool('d')] },
          { content: 'final summary', id: 'final' },
        ] as AssistantContentBlock[],
        id: 'group',
      },
      { hasActiveOperation: false, isGenerating: false },
    );

    const rendered = view.segments.flatMap((segment) =>
      segment.kind === 'answer' ? [segment.block] : segment.blocks,
    );

    expect(rendered.filter((block) => block.id === 'wake')).toHaveLength(2);
    expect(
      rendered.filter((block) => block.showTaskCompletionNotice).map((block) => block.id),
    ).toEqual(['wake', 'done', 'wake2']);
    expect(rendered.find((block) => block.id === 'wake')?.showTaskCompletionNotice).toBe(true);
  });
});

describe('buildChainView MCP App views', () => {
  const appTool = {
    apiName: 'show_dashboard',
    arguments: '{}',
    id: 't1',
    identifier: 'dash',
    result: { content: 'ok', id: 'r1', state: { mcpApp: { resourceUri: 'ui://dash/view' } } },
    type: 'mcp' as const,
  };
  const nextTool = { ...appTool, apiName: 'search', id: 't2', result: undefined };
  // The segment key the group renders the view under (`getChainSegmentKey`)
  const viewKey = (tools: unknown[]) =>
    buildChainView(
      { blocks: [{ content: '', id: 'step1', tools }] as AssistantContentBlock[], id: 'group' },
      { hasActiveOperation: true, isGenerating: true },
    ).segments.flatMap((segment) => (segment.kind === 'workflow' ? segment.blocks : []))[0]
      ?.renderKey;

  it('keeps the key of a lone view once the model calls another tool in its step', () => {
    const alone = viewKey([appTool]);

    expect(alone).toBeDefined();
    expect(viewKey([appTool, nextTool])).toBe(alone);
  });
});

describe('buildChainView answer keys', () => {
  const tool = (id: string) => ({
    apiName: 'read',
    arguments: '{}',
    id,
    identifier: 'test',
    result: { content: 'done', id: `${id}-result` },
    type: 'default' as const,
  });
  const answers = (blocks: AssistantContentBlock[], isGenerating: boolean) =>
    buildChainView(
      { blocks, id: 'group' },
      { hasActiveOperation: isGenerating, isGenerating },
    ).segments.flatMap((segment) =>
      segment.kind === 'answer'
        ? [{ content: segment.block.content, key: segment.block.renderKey }]
        : [],
    );

  it.each([
    'I am inspecting the credentials.',
    '## Inspection\n\nI am inspecting the credential storage.',
  ])('preserves the streamed prose key when the same step gains tool calls: %s', (content) => {
    const first = { content: '', id: 'first', tools: [tool('a'), tool('b')] };
    const prose = { content, id: 'prose' };
    const before = answers([first, prose], true);
    expect(before).toEqual([{ content: prose.content, key: 'prose' }]);
    expect(answers([first, { ...prose, tools: [tool('c')] }], true)).toEqual(before);
  });

  it.each(['A short summary.', '## Summary\n\nThe implementation is complete.'])(
    'preserves narration and final answer keys when generation ends: %s',
    (content) => {
      const blocks = [
        { content: '', id: 'first', tools: [tool('a'), tool('b')] },
        { content: 'Inspecting credentials.', id: 'middle', tools: [tool('c')] },
        { content, id: 'final' },
      ];
      const streaming = answers(blocks, true);
      expect(streaming).toEqual([
        { content: 'Inspecting credentials.', key: 'middle' },
        { content, key: 'final' },
      ]);
      expect(answers(blocks, false)).toEqual(streaming);
    },
  );
});

describe('buildChainView image reads', () => {
  const tool = (id: string, apiName: string, state?: unknown, identifier = 'claude-code') => ({
    apiName,
    arguments: '{}',
    id,
    identifier,
    result: { content: 'ok', id: `r-${id}`, state },
    type: 'default' as const,
  });
  const imageRead = tool('read', 'Read', { images: [{ url: 'https://x/a.png' }] });
  const generated = tool(
    'gen',
    'generateImage',
    { generations: [{ asset: { url: 'https://x/g.png' } }] },
    'lobe-image-generation',
  );
  const mcpApp = tool('app', 'show', { mcpApp: { resourceUri: 'ui://dash/view' } }, 'dash');
  const workflowRows = (tools: unknown[], state: { showImageReads?: boolean }) =>
    buildChainView(
      { blocks: [{ content: '', id: 'step', tools }] as AssistantContentBlock[], id: 'group' },
      { hasActiveOperation: false, isGenerating: false, ...state },
    ).segments.filter((segment) => segment.kind === 'workflow');

  it('breaks an image read out of its step by default', () => {
    const rows = workflowRows([tool('a', 'Grep'), imageRead, tool('b', 'Bash')], {});

    expect(rows).toHaveLength(3);
  });

  it('folds an image read into the run when the setting is off', () => {
    const rows = workflowRows([tool('a', 'Grep'), imageRead, tool('b', 'Bash')], {
      showImageReads: false,
    });

    expect(rows).toHaveLength(1);
    expect(
      rows[0]!.kind === 'workflow' && rows[0]!.blocks.flatMap((b) => b.tools ?? []),
    ).toHaveLength(3);
  });

  it('still breaks out produced images and MCP App views when the setting is off', () => {
    expect(
      workflowRows([tool('a', 'Grep'), generated, tool('b', 'Bash')], { showImageReads: false }),
    ).toHaveLength(3);
    expect(
      workflowRows([tool('a', 'Grep'), mcpApp, tool('b', 'Bash')], {
        showImageReads: false,
      }),
    ).toHaveLength(3);
  });
});

describe('buildChainViews steered continuations', () => {
  const doneTool = (id: string) => ({
    apiName: 'command_execution',
    arguments: '{}',
    id,
    identifier: 'test',
    result: { content: 'ok', id: `r-${id}` },
    type: 'default' as const,
  });

  it('settles earlier chains once a steer continuation follows while the shared run streams', () => {
    const views = buildChainViews(
      [
        {
          blocks: [{ content: '', id: 'a1', tools: [doneTool('t1'), doneTool('t2')] }],
          id: 'group-1',
        },
        {
          blocks: [
            {
              content: '',
              id: 'b1',
              tools: [doneTool('t3'), { ...doneTool('t4'), result: undefined }],
            },
          ],
          id: 'group-2',
          steerUserId: 'steer-1',
        },
      ],
      {
        activeFlags: [true, true],
        generatingFlags: [true, true],
      },
    );

    expect(views[0]!.isGenerating).toBe(false);
    expect(views[0]!.workflowChromeComplete).toBe(true);
    expect(views[1]!.isGenerating).toBe(true);
    expect(views[1]!.workflowChromeComplete).toBe(false);

    const firstWorkflow = views[0]!.segments[0]!;
    const secondWorkflow = views[1]!.segments[0]!;
    expect(firstWorkflow.kind).toBe('workflow');
    expect(secondWorkflow.kind).toBe('workflow');
    if (firstWorkflow.kind === 'workflow' && secondWorkflow.kind === 'workflow') {
      expect(isWorkflowSegmentChromeComplete(views[0]!, 0, firstWorkflow.blocks)).toBe(true);
      expect(isWorkflowSegmentChromeComplete(views[1]!, 0, secondWorkflow.blocks)).toBe(false);
    }
  });

  it('keeps workflow chrome incomplete when an earlier steered chain holds a pending intervention', () => {
    const views = buildChainViews(
      [
        {
          blocks: [
            {
              content: '',
              id: 'a1',
              tools: [
                doneTool('t1'),
                { ...doneTool('t2'), intervention: { status: 'pending' }, result: undefined },
              ],
            },
          ],
          id: 'group-1',
        },
        {
          blocks: [{ content: 'Continuing.', id: 'b1' }],
          id: 'group-2',
          steerUserId: 'steer-1',
        },
      ],
      {
        activeFlags: [true, true],
        generatingFlags: [true, true],
      },
    );

    const firstWorkflow = views[0]!.segments[0]!;
    expect(firstWorkflow.kind).toBe('workflow');
    if (firstWorkflow.kind === 'workflow') {
      expect(isWorkflowSegmentChromeComplete(views[0]!, 0, firstWorkflow.blocks)).toBe(false);
    }
  });
});

describe('shouldInlineWorkflowSegment and trailing reasoning after breakout tools', () => {
  const activateTool = {
    apiName: 'activateTools',
    arguments: '{}',
    id: 'tool-activate',
    identifier: 'lobe-tools',
    result: { content: 'ok', id: 'r-activate' },
    type: 'builtin' as const,
  };
  const generateImageTool = {
    apiName: 'generateImage',
    arguments: '{}',
    id: 'tool-image',
    identifier: 'lobe-image-generation',
    result: {
      content: 'ok',
      id: 'r-image',
      state: { generations: [{ asset: { url: 'https://x/img.png' } }] },
    },
    type: 'builtin' as const,
  };

  it('inlines a 0-tool trailing reasoning segment after a standalone breakout tool instead of wrapping it in WorkflowCollapse', () => {
    // Regression: a breakout deliverable tool (`generateImage`) prevents the
    // final block's trailing reasoning from merging into the preceding workflow
    // segment, producing a 0-tool workflow segment. Wrapping that segment in
    // WorkflowCollapse left a permanent "Working..." row after the turn ended.
    const view = buildChainView(
      {
        blocks: [
          { content: '', id: 'step-1', tools: [activateTool] },
          { content: '', id: 'step-2', tools: [generateImageTool] },
          {
            content: 'Here is your generated image.',
            id: 'step-3',
            reasoning: { content: 'Summarizing the generated image.', duration: 4000 },
          },
        ] as AssistantContentBlock[],
        id: 'group-image',
      },
      { hasActiveOperation: false, isGenerating: false },
    );

    const reasoningSegment = view.segments.find(
      (segment) =>
        segment.kind === 'workflow' && segment.blocks.some((block) => block.id === 'step-3'),
    );
    expect(reasoningSegment).toBeDefined();
    expect(reasoningSegment?.kind).toBe('workflow');
    if (reasoningSegment?.kind === 'workflow') {
      expect(shouldInlineWorkflowSegment(reasoningSegment.blocks)).toBe(true);
      expect(isCollapsibleWorkflowSegment(reasoningSegment)).toBe(false);
    }
  });

  it('hides the tail running indicator when a trailing tool-less block is actively reasoning, but keeps it for an empty shell', () => {
    const reasoningView = buildChainView(
      {
        blocks: [
          { content: '', id: 'step-1', tools: [activateTool] },
          { content: '', id: 'step-2', tools: [generateImageTool] },
          {
            content: '',
            id: 'step-3',
            reasoning: { content: 'Thinking about the caption...' },
          },
        ] as AssistantContentBlock[],
        id: 'group-image',
      },
      { hasActiveOperation: true, isGenerating: true },
    );
    expect(reasoningView.showTailRunningIndicator).toBe(false);

    const multimodalReasoningView = buildChainView(
      {
        blocks: [
          { content: '', id: 'step-1', tools: [activateTool] },
          { content: '', id: 'step-2', tools: [generateImageTool] },
          {
            content: '',
            id: 'step-3',
            reasoning: {
              tempDisplayContent: [{ image: 'data:image/png;base64,abc', type: 'image' }],
            },
          },
        ] as AssistantContentBlock[],
        id: 'group-image',
      },
      { hasActiveOperation: true, isGenerating: true },
    );
    expect(multimodalReasoningView.showTailRunningIndicator).toBe(false);

    const emptyShellView = buildChainView(
      {
        blocks: [
          { content: '', id: 'step-1', tools: [activateTool] },
          { content: '', id: 'step-2', tools: [generateImageTool] },
          { content: '', id: 'step-3' },
        ] as AssistantContentBlock[],
        id: 'group-image',
      },
      { hasActiveOperation: true, isGenerating: true },
    );
    expect(emptyShellView.showTailRunningIndicator).toBe(true);
  });

  describe('tail running indicator below a tool with an empty result row', () => {
    const showsTail = (tool: object, laterBlocks: object[] = []) =>
      buildChainView(
        {
          blocks: [
            { content: 'Starting the login.', id: 'step-1', tools: [{ ...activateTool, ...tool }] },
            ...laterBlocks,
          ] as AssistantContentBlock[],
          id: 'step-1',
        },
        { hasActiveOperation: true, isGenerating: true },
      ).showTailRunningIndicator;

    it('stays hidden while the long command is waited on, its row already counts the time', () => {
      expect(showsTail({ result: { content: '', id: 'r1', state: { status: 'pending' } } })).toBe(
        false,
      );
    });

    it('shows once the tool has settled', () => {
      expect(showsTail({ result: { content: 'done', id: 'r1' } })).toBe(true);
      expect(showsTail({ result: { content: '', contentLength: 12, id: 'r1' } })).toBe(true);
      expect(showsTail({ result: { content: '', error: { type: 'x' }, id: 'r1' } })).toBe(true);
      expect(
        showsTail({ intervention: { status: 'aborted' }, result: { content: '', id: 'r1' } }),
      ).toBe(true);
    });

    it('shows once the next step has started, even if the tool returned nothing', () => {
      expect(
        showsTail({ result: { content: '', id: 'r1' } }, [{ content: '', id: 'step-2' }]),
      ).toBe(true);
    });
  });
});
