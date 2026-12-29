// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_REFERENCE_ENTRIES,
  mergeReferenceKnowledge,
  parseReferenceKnowledge,
  REFERENCE_KNOWLEDGE_FILENAME,
  ReferenceKnowledgeService,
  renderReferenceKnowledge,
} from '../referenceKnowledge';

const { getDocument, upsertDocument, upsertDocumentByFilename } = vi.hoisted(() => ({
  getDocument: vi.fn(),
  upsertDocument: vi.fn(),
  upsertDocumentByFilename: vi.fn(),
}));

vi.mock('@/server/services/agentDocuments', () => ({
  AgentDocumentsService: class {
    getDocument = getDocument;
    upsertDocument = upsertDocument;
    upsertDocumentByFilename = upsertDocumentByFilename;
  },
}));

beforeEach(() => {
  getDocument.mockReset();
  upsertDocument.mockReset();
  upsertDocumentByFilename.mockReset();
});

describe('reference knowledge document', () => {
  it('reads back what it wrote, newest first', () => {
    const entries = [
      { date: '2026-12-22', text: 'HN 工厂门幅 160cm，20 元一米' },
      { date: '2026-12-21', text: '工厂代码 HN 是湖南厂' },
    ];

    expect(parseReferenceKnowledge(renderReferenceKnowledge(entries))).toEqual(entries);
  });

  it('keeps a line the user edited by hand, even without a date', () => {
    expect(parseReferenceKnowledge('# 参考资料\n\n- 快递费江浙沪 5 元\n')).toEqual([
      { date: '', text: '快递费江浙沪 5 元' },
    ]);
  });

  it('does not list one fact twice, whatever the spacing or punctuation', () => {
    const merged = mergeReferenceKnowledge(
      [{ date: '2026-12-21', text: 'HN 工厂门幅 160cm，20 元一米' }],
      [
        { date: '2026-12-22', text: 'HN工厂门幅160cm, 20元一米' },
        { date: '2026-12-22', text: '烫画膜 0.8 元一张' },
      ],
    );

    expect(merged.added).toBe(1);
    expect(merged.entries.map((entry) => entry.text)).toEqual([
      '烫画膜 0.8 元一张',
      'HN 工厂门幅 160cm，20 元一米',
    ]);
  });

  it('drops the oldest entries past the cap', () => {
    const existing = Array.from({ length: MAX_REFERENCE_ENTRIES }, (_, index) => ({
      date: '2026-12-01',
      text: `fact ${index}`,
    }));

    const merged = mergeReferenceKnowledge(existing, [{ date: '2026-12-22', text: 'new fact' }]);

    expect(merged.entries).toHaveLength(MAX_REFERENCE_ENTRIES);
    expect(merged.entries[0].text).toBe('new fact');
    expect(merged.entries.at(-1)?.text).toBe(`fact ${MAX_REFERENCE_ENTRIES - 2}`);
  });
});

describe('ReferenceKnowledgeService.append', () => {
  const entry = { date: '2026-12-22', text: 'HN 工厂门幅 160cm' };

  it('creates the document on first use, as a system write outside the user quota', async () => {
    getDocument.mockResolvedValue(undefined);

    const added = await new ReferenceKnowledgeService({} as never, 'user_1').append('agent_1', [
      entry,
    ]);

    expect(added).toBe(1);
    expect(upsertDocument).toHaveBeenCalledWith({
      agentId: 'agent_1',
      content: expect.stringContaining('- HN 工厂门幅 160cm（2026-12-22）'),
      filename: REFERENCE_KNOWLEDGE_FILENAME,
      source: 'system',
    });
  });

  it('rewrites an existing document through its history, and leaves it alone when nothing is new', async () => {
    getDocument.mockResolvedValue({ content: renderReferenceKnowledge([entry]) });
    const service = new ReferenceKnowledgeService({} as never, 'user_1');

    expect(await service.append('agent_1', [entry])).toBe(0);
    expect(upsertDocumentByFilename).not.toHaveBeenCalled();

    expect(
      await service.append('agent_1', [{ date: '2026-12-22', text: '烫画膜 0.8 元一张' }]),
    ).toBe(1);
    expect(upsertDocumentByFilename).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agent_1', filename: REFERENCE_KNOWLEDGE_FILENAME }),
    );
  });
});
