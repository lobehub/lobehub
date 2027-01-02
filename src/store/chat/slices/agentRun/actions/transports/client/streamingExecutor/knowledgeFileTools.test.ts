import { describe, expect, it } from 'vitest';

import { mayNeedKnowledgeFileRead } from './knowledgeFileTools';

describe('mayNeedKnowledgeFileRead', () => {
  const file = {
    createdAt: new Date(0),
    enabled: true,
    id: 'knowledge-file',
    name: 'notes.txt',
    size: 100,
    type: 'text/plain',
    updatedAt: new Date(0),
    url: 'https://example.invalid/notes.txt',
  };

  it('keeps the read tool available before a text knowledge file is hydrated', () => {
    expect(mayNeedKnowledgeFileRead(file)).toBe(true);
  });

  it('uses the stored original length when hydrated text is already truncated', () => {
    expect(
      mayNeedKnowledgeFileRead({
        ...file,
        content: 'preview',
        originalCharCount: 100_001,
      }),
    ).toBe(true);
  });

  it('leaves the read tool off for short, disabled, and unsupported files', () => {
    expect(mayNeedKnowledgeFileRead({ ...file, content: 'short' })).toBe(false);
    expect(mayNeedKnowledgeFileRead({ ...file, enabled: false })).toBe(false);
    expect(mayNeedKnowledgeFileRead({ ...file, type: 'image/png' })).toBe(false);
  });
});
