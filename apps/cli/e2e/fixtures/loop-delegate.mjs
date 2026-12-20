// The device-side test entrypoint can only echo the synthetic marker. It
// never loads an installed coding agent or interprets prompt text as code.
import assert from 'node:assert/strict';

const operationId = process.argv[process.argv.indexOf('--operation-id') + 1];
assert.match(operationId, /^op_go_[\da-f]{32}$/);
assert(process.argv.includes('jsonl'));
assert(!process.env.LOBEHUB_JWT && !process.env.LOBEHUB_CLI_API_KEY);
let body = '';
for await (const part of process.stdin) body += part;
const marker = body.match(/LOOPDELEGATE\d+/)?.[0];
assert(marker);
process.stdout.write(
  JSON.stringify({
    type: 'stream_chunk',
    operationId,
    stepIndex: 0,
    timestamp: Date.now(),
    data: {
      chunkType: 'text',
      content: 'Synthetic device answered ' + marker + '.',
      snapshotMode: 'replace',
      snapshotSeq: 1,
    },
  }) + '\n',
);
