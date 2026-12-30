// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { serializeDataExport } from './serialize';

async function* batches(list: { rows: any[]; table: string }[]) {
  for (const batch of list) yield batch;
}

const collect = async (chunks: AsyncIterable<string>) => {
  const pieces: string[] = [];
  for await (const chunk of chunks) pieces.push(chunk);
  return pieces;
};

describe('serializeDataExport', () => {
  it('writes the same text as stringifying the whole export at once', async () => {
    const createdAt = new Date('2026-01-02T03:04:05.000Z');
    const list = [
      { rows: [{ id: 's1', settings: { a: 1 } }], table: 'userSettings' },
      { rows: [], table: 'agents' },
      { rows: [{ createdAt, id: 'm1', content: 'quote " and \\u2028' }], table: 'messages' },
      {
        rows: [{ createdAt, id: 'm2', content: null, tools: [{ x: undefined }] }],
        table: 'messages',
      },
      { rows: [], table: 'messages' },
      { rows: [{ id: 'm3' }], table: 'messages' },
      { rows: [], table: 'topics' },
      { rows: [{ agentId: 'a', sessionId: 's' }], table: 'agentsToSessions' },
    ];

    const data: Record<string, any[]> = {};
    for (const { rows, table } of list) data[table] = [...(data[table] ?? []), ...rows];

    const text = (await collect(serializeDataExport(batches(list), 'hash'))).join('');

    expect(text).toBe(JSON.stringify({ data, mode: 'postgres', schemaHash: 'hash' }));
  });

  it('omits a missing schema hash like JSON.stringify does', async () => {
    const text = (await collect(serializeDataExport(batches([]), undefined))).join('');

    expect(text).toBe(JSON.stringify({ data: {}, mode: 'postgres', schemaHash: undefined }));
  });

  it('hands out one piece per batch instead of the whole export', async () => {
    const list = Array.from({ length: 5 }, (_, i) => ({
      rows: [{ id: `m${i}` }],
      table: 'messages',
    }));

    const pieces = await collect(serializeDataExport(batches(list), 'hash'));

    // Opening, one piece per batch, closing bracket, trailer.
    expect(pieces).toHaveLength(list.length + 3);
  });
});
