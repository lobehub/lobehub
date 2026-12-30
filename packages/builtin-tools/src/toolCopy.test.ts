import { describe, expect, it } from 'vitest';

import { getBuiltinToolCopy, registerBuiltinToolCopies } from './toolCopy';

const copy = (title: string) => ({
  apis: { run: { action: 'Run', running: 'Running', settled: 'Ran' } },
  title,
});

registerBuiltinToolCopies({
  'some-downstream-tool': { 'en-US': copy('Tool'), 'zh-CN': copy('工具') },
});

describe('builtin tool copy', () => {
  it('reads the copy in the current language, and English for one without a translation', () => {
    expect(getBuiltinToolCopy('some-downstream-tool', 'zh-CN')?.title).toBe('工具');
    expect(getBuiltinToolCopy('some-downstream-tool', 'ja-JP')?.title).toBe('Tool');
    expect(getBuiltinToolCopy('some-downstream-tool')?.title).toBe('Tool');
  });

  it('has nothing for a tool that registered none', () => {
    expect(getBuiltinToolCopy('some-mcp', 'en-US')).toBeUndefined();
  });
});
