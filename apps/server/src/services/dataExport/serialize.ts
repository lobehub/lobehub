import type { DataExportBatch } from '@/database/repositories/dataExporter';

/**
 * Writes a data export as JSON text, one table batch at a time.
 *
 * The concatenated output is the same text as
 * `JSON.stringify({ data, mode: 'postgres', schemaHash })` with `data` built
 * from the same batches, so existing importers read it unchanged. Each piece
 * is a single batch of rows, so neither the whole account nor its whole JSON
 * text is ever held in memory, and no single `JSON.stringify` call runs long
 * enough to stall the event loop the way stringifying a full export did.
 */
export async function* serializeDataExport(
  batches: AsyncIterable<DataExportBatch>,
  schemaHash: string | undefined,
): AsyncGenerator<string> {
  yield '{"data":{';

  let currentTable: string | undefined;
  let rowsInTable = 0;

  for await (const { rows, table } of batches) {
    let text = '';
    if (table !== currentTable) {
      if (currentTable !== undefined) text += '],';
      text += `${JSON.stringify(table)}:[`;
      currentTable = table;
      rowsInTable = 0;
    }

    for (const row of rows) {
      if (rowsInTable > 0) text += ',';
      text += JSON.stringify(row);
      rowsInTable += 1;
    }

    if (text) yield text;
  }

  if (currentTable !== undefined) yield ']';

  // `JSON.stringify` drops a key whose value is undefined.
  yield schemaHash === undefined
    ? '},"mode":"postgres"}'
    : `},"mode":"postgres","schemaHash":${JSON.stringify(schemaHash)}}`;
}
