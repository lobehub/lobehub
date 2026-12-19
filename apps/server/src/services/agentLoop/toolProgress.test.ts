import { describe, expect, it } from 'vitest';

import { ToolProgress } from './toolProgress';

describe('tool progress', () => {
  it('coalesces slow consumers and drops reordered, invalid and post-terminal reports', async () => {
    const p = new ToolProgress();
    const read = p.read();
    const pending = read.next();
    p.report({ progress: 1, total: 8 });
    expect((await pending).value).toBe('{"progress":1,"total":8}');
    p.report({ progress: 2, total: 8 });
    p.report({ progress: 4, total: 8 });
    p.report({ progress: 3, total: 8 });
    p.report({ progress: 10, total: 8 });
    p.close();
    p.report({ progress: 11, total: 12 });
    expect(await Array.fromAsync(read)).toEqual(['{"progress":4,"total":8}']);
  });
  it('releases an empty progress stream on completion', async () => {
    const p = new ToolProgress();
    const pending = p.read().next();
    p.close();
    expect((await pending).done).toBe(true);
  });
});
