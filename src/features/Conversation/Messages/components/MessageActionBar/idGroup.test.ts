import { describe, expect, it } from 'vitest';

import { withIdGroup } from './idGroup';

const nested = { children: ['copyMessageId', 'copyOperationId'], key: 'advanced' };

describe('withIdGroup', () => {
  it('nests the ids under Advanced, right before the group holding Delete', () => {
    expect(withIdGroup(['copy', 'divider', 'select', 'divider', 'del'], { flat: false })).toEqual([
      'copy',
      'divider',
      'select',
      'divider',
      nested,
      'divider',
      'del',
    ]);
  });

  it('lists the ids directly when flat', () => {
    expect(withIdGroup(['copy', 'divider', 'del'], { flat: true })).toEqual([
      'copy',
      'divider',
      'copyMessageId',
      'copyOperationId',
      'divider',
      'del',
    ]);
  });

  it('stays before Delete when another group follows it', () => {
    expect(
      withIdGroup(['copy', 'divider', 'del', 'divider', 'regenerate'], { flat: true }),
    ).toEqual([
      'copy',
      'divider',
      'copyMessageId',
      'copyOperationId',
      'divider',
      'del',
      'divider',
      'regenerate',
    ]);
  });

  it('is appended when the menu has no Delete', () => {
    expect(withIdGroup([], { flat: false })).toEqual(['divider', nested]);
  });

  it('keeps the other advanced actions out of the flat list', () => {
    const advanced = ['saveAsEvalCase'];
    expect(withIdGroup([], { advanced, flat: true })).toEqual([
      'divider',
      'copyMessageId',
      'copyOperationId',
    ]);
    expect(withIdGroup([], { advanced, flat: false })).toEqual([
      'divider',
      { children: ['copyMessageId', 'copyOperationId', 'saveAsEvalCase'], key: 'advanced' },
    ]);
  });
});
