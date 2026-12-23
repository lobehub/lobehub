import { describe, expect, it } from 'vitest';

import {
  blockContainsMessage,
  chainContainsMessage,
  findRevealBlockIndex,
  segmentsContainMessage,
} from './revealTarget';
import type { GroupRenderSegment } from './segments';
import type { RenderableAssistantContentBlock } from './types';

const block = (id: string, toolResultIds: string[] = []): RenderableAssistantContentBlock => ({
  content: `block ${id}`,
  createdAt: 0,
  id,
  role: 'assistant',
  tools: toolResultIds.map((result_msg_id, idx) => ({
    apiName: 'read',
    arguments: '{}',
    id: `tool_${id}_${idx}`,
    identifier: 'test',
    result_msg_id,
    type: 'builtin',
  })),
  updatedAt: 0,
});

describe('revealTarget helpers', () => {
  it('matches direct block ids and nested tool result message ids', () => {
    const target = block('b_2', ['tool_msg_2']);
    expect(blockContainsMessage(target, 'b_2')).toBe(true);
    expect(blockContainsMessage(target, 'tool_msg_2')).toBe(true);
    expect(blockContainsMessage(target, 'other')).toBe(false);
  });

  it('finds reveal matches across chains, segments, and block indices', () => {
    const blocks = [block('b_0'), block('b_1'), block('b_2', ['tool_res_2']), block('b_3')];
    const segments: GroupRenderSegment[] = [{ blocks: blocks.slice(0, 3), kind: 'workflow' }];

    expect(chainContainsMessage({ blocks, id: 'grp_1' }, 'tool_res_2')).toBe(true);
    expect(chainContainsMessage({ blocks, id: 'grp_1' }, 'missing')).toBe(false);
    expect(segmentsContainMessage(segments, 'b_1')).toBe(true);
    expect(segmentsContainMessage(segments, 'b_3')).toBe(false);
    expect(findRevealBlockIndex(blocks, 'tool_res_2')).toBe(2);
    expect(findRevealBlockIndex(blocks, 'missing')).toBeUndefined();
  });
});
