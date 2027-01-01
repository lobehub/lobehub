import { describe, expect, it } from 'vitest';

import type { AssistantContentBlock } from '@/types/index';

import { buildChainView } from './groupChain';
import { getChainSegmentKey } from './renderChainSegment';
import type { GroupRenderSegment } from './segments';
import { splitProcessForFold } from './segments';

const tool = (id: string, apiName: string, state?: Record<string, unknown>) =>
  ({
    apiName,
    id,
    identifier: 'weather-demo',
    result: { content: 'ok', id: `${id}-r`, state },
  }) as any;

const blocks = [
  { content: '', id: 'step-1', tools: [tool('t1', 'search_city')] },
  { content: '', id: 'step-2', tools: [tool('t2', 'get_air_quality')] },
  {
    content: '',
    id: 'step-3',
    tools: [
      tool('t3', 'get_weather', { content: [], mcpApp: { resourceUri: 'ui://weather/view' } }),
    ],
  },
  { content: 'Paris looks good for a day out.', id: 'step-4' },
] as AssistantContentBlock[];

const view = (chainBlocks: AssistantContentBlock[]) =>
  buildChainView(
    { blocks: chainBlocks, id: 'assistant-1' },
    { hasActiveOperation: false, isGenerating: false },
  );

const blockIds = (segments: GroupRenderSegment[]) =>
  segments.flatMap((segment) =>
    segment.kind === 'workflow' ? segment.blocks.map((block) => block.id) : [segment.block.id],
  );

// The group's layout once a turn's process may fold (Group.tsx renders these slices)
describe('folding a turn with an MCP App view', () => {
  it('keeps the view out of the fold, between the folded steps and the answer', () => {
    const chain = view(blocks);
    const { finalSegments, liftedSegments, processSegments } = splitProcessForFold(chain.segments);

    expect(blockIds(processSegments)).toEqual(['step-1', 'step-2']);
    expect(blockIds(liftedSegments)).toEqual(['step-3']);
    expect(blockIds(finalSegments)).toEqual(['step-4']);
  });

  it('keys the view by its place in the whole turn, so folding does not remount it', () => {
    const chain = view(blocks);
    const viewSegment = splitProcessForFold(chain.segments).liftedSegments[0]!;

    // The same key the unfolded turn renders the segment under
    expect(getChainSegmentKey(chain, viewSegment)).toBe(
      getChainSegmentKey(
        chain,
        chain.segments.find((s) => blockIds([s]).includes('step-3'))!,
      ),
    );
  });
});

describe('folding a turn with an A2UI card', () => {
  const card = (id: string, state?: Record<string, unknown>) =>
    ({
      apiName: 'renderUI',
      id,
      identifier: 'lobe-a2ui',
      result: { content: 'ok', id: `${id}-r`, state },
    }) as any;
  const drawn = { surface: { operations: [], surfaceId: 'profile' } };

  const cardBlocks = [
    { content: '', id: 'step-1', tools: [tool('t1', 'search_city')] },
    {
      content: '',
      id: 'step-2',
      tools: [card('c-failed'), card('c-ok', drawn)],
    },
    { content: 'Here is your card.', id: 'step-3' },
  ] as AssistantContentBlock[];

  it('lifts the drawn card out of the fold, and folds the failed draw', () => {
    const chain = view(cardBlocks);
    const { finalSegments, liftedSegments, processSegments } = splitProcessForFold(chain.segments);

    const toolIds = (segments: GroupRenderSegment[]) =>
      segments.flatMap((segment) =>
        segment.kind === 'workflow'
          ? segment.blocks.flatMap((block) => block.tools?.map((t) => t.id) ?? [])
          : [],
      );

    expect(toolIds(liftedSegments)).toEqual(['c-ok']);
    expect(toolIds(processSegments)).toEqual(['t1', 'c-failed']);
    expect(blockIds(finalSegments)).toEqual(['step-3']);
  });
});
