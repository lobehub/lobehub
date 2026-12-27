import { describe, expect, it } from 'vitest';

import { findRunRowIds } from './runRows';

const run = { assistantMessageId: 'placeholder', operationId: 'op' };
const placeholder = { id: 'placeholder', role: 'assistant' };
const steered = (id: string, parentId: string, steerOperationId?: string | null) => ({
  id,
  metadata: { steer: true, ...(steerOperationId !== undefined && { steerOperationId }) },
  parentId,
  role: 'user',
});

describe('findRunRowIds', () => {
  it('knows the placeholder the run started with before it is claimed', () => {
    expect(findRunRowIds([placeholder], run)).toEqual(['placeholder']);
  });

  it('counts the messages that joined the run, wherever they are stored', () => {
    const rows = [
      placeholder,
      { id: 'step', metadata: { operationId: 'op' }, parentId: 'placeholder', role: 'assistant' },
      { id: 'other', metadata: { operationId: 'op-2' }, role: 'assistant' },
      steered('joined', 'other', 'op'),
      steered('joined-before-the-stamp', 'step'),
    ];
    expect(findRunRowIds(rows, run)).toEqual([
      'placeholder',
      'step',
      'joined',
      'joined-before-the-stamp',
    ]);
  });

  it("leaves out user messages of other turns, even right under the run's answer", () => {
    const rows = [
      placeholder,
      { id: 'next-turn', parentId: 'placeholder', role: 'user' },
      steered('joined-another-run', 'placeholder', 'op-2'),
      steered('sent-now', 'placeholder', null),
      steered('before-the-stamp-elsewhere', 'other'),
    ];
    expect(findRunRowIds(rows, run)).toEqual(['placeholder']);
  });

  it('matches nothing by a missing operation id', () => {
    expect(
      findRunRowIds([placeholder, steered('sent-now', 'placeholder', null)], {
        assistantMessageId: 'placeholder',
      }),
    ).toEqual(['placeholder']);
  });
});
