// Entry of the headless editor worker thread, bundled by scripts/buildFileParseWorker.mts next to
// the file-parse worker. The thread lives across jobs and runs one at a time: a job arrives as a
// message, its outcome goes back as one message with the same id. Hydrating and exporting a long
// document holds the CPU for seconds, which is why it is not on the request thread. One job at a
// time is also what the editor needs: it keeps process-global node state while hydrating.
// Keep the imports to editor code: no document service, database or auth code.
import { parentPort } from 'node:worker_threads';

import { runHeadlessEditorJob } from '@/server/services/agentDocuments/headlessEditorJobs';

import type { HeadlessEditorWorkerRequest, HeadlessEditorWorkerResponse } from './protocol';

const port = parentPort;
if (!port) throw new Error('headlessEditorWorker must run inside a worker thread');

port.on('message', async ({ id, job }: HeadlessEditorWorkerRequest) => {
  let response: HeadlessEditorWorkerResponse;
  try {
    response = { id, type: 'result', value: await runHeadlessEditorJob(job) };
  } catch (error) {
    const { message, name } = error instanceof Error ? error : new Error(String(error));
    response = { error: { message, name }, id, type: 'error' };
  }
  port.postMessage(response);
});
