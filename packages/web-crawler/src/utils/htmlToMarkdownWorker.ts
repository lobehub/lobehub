// Entry of the HTML → markdown worker thread, bundled by scripts/buildFileParseWorker.mts next to
// the file-parse worker. One thread per page: the HTML arrives in `workerData`, the outcome goes
// back as one message. The conversion can hold the CPU for seconds, which is why it is not on the
// request thread. Keep the imports to the parsing code.
import { parentPort, workerData } from 'node:worker_threads';

import type { HtmlToMarkdownOptions } from './htmlToMarkdown';
import { htmlToMarkdown } from './htmlToMarkdown';
import type { HtmlParseWorkerMessage } from './parseHtmlToMarkdown';

const { html, options } = workerData as { html: string; options: HtmlToMarkdownOptions };

let message: HtmlParseWorkerMessage;
try {
  message = { type: 'result', value: htmlToMarkdown(html, options) };
} catch (error) {
  message = {
    error: {
      message: error instanceof Error ? error.message : String(error),
      name: error instanceof Error ? error.name : 'Error',
    },
    type: 'error',
  };
}

parentPort!.postMessage(message);
