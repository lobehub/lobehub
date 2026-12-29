// Entry of the Loro room worker thread, bundled by scripts/buildFileParseWorker.mts next to the
// file-parse worker (loro-crdt with its WebAssembly inlined). The runner gives every thread one job
// and terminates it after: the thread's WebAssembly memory, which never shrinks, goes with it.
// Keep the imports to editor and Loro code: no document service, database or auth code.
import { parentPort } from 'node:worker_threads';

import type {
  HeadlessEditorWorkerRequest,
  HeadlessEditorWorkerResponse,
} from '@/server/services/headlessEditorWorker/protocol';

import type { LoroRoomJob } from './jobs';
import { runLoroRoomJobHere } from './jobs';

const port = parentPort;
if (!port) throw new Error('loroRoomWorker must run inside a worker thread');

port.on('message', async ({ id, job }: HeadlessEditorWorkerRequest<LoroRoomJob>) => {
  let response: HeadlessEditorWorkerResponse;
  try {
    response = { id, type: 'result', value: await runLoroRoomJobHere(job) };
  } catch (error) {
    const { message, name } = error instanceof Error ? error : new Error(String(error));
    response = { error: { message, name }, id, type: 'error' };
  }
  port.postMessage(response);
});
