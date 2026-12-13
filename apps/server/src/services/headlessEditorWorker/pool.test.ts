// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildFileParseWorker } from '../../../../../scripts/buildFileParseWorker.mjs';
import { AgentDocumentEditRejectedError } from '../agentDocuments/editRejectedError';
import type { HeadlessEditorJob } from '../agentDocuments/headlessEditorJobs';
import { runHeadlessEditorJob } from '../agentDocuments/headlessEditorJobs';
import type { HeadlessEditorPool } from './pool';
import { createHeadlessEditorPool } from './pool';
import { HeadlessEditorUnavailableError } from './protocol';

// The real build artifact in real threads: this is what a deployment runs.
const BUILD_TIMEOUT_MS = 120_000;
const LARGE_DOCUMENT_TEST_TIMEOUT_MS = 60_000;

const MARKDOWN = `# Release notes

Budget: $100k and $x$ stay plain text.

1. ## Heading item
2. Plain item

- [ ] a task
- nested
  - child

| a | b |
| - | - |
| 1 | 2 |

\`\`\`ts
const answer = 42;
\`\`\`

$$
E = mc^2
$$
`;

/** A docs-style page of about `chars` characters: headings, prose, lists, tables and code. */
const docsPage = (chars: number) => {
  let page = '# Docs\n\n';
  for (let i = 0; page.length < chars; i++) {
    page += `## Section ${i}\n\nSome text with **bold**, _italic_, \`code\` and a [link](https://example.com/${i}). Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n\n- item ${i}\n  - nested\n\n| a | b |\n| - | - |\n| ${i} | v |\n\n\`\`\`ts\nconst x${i} = ${i};\n\`\`\`\n\n`;
  }
  return page;
};

/** Ids minted from Markdown differ on every parse: number them by first appearance. */
const canonicalIds = (value: unknown) => {
  const ids = new Map<string, string>();
  const rename = (id: string) => {
    if (!ids.has(id)) ids.set(id, `n${ids.size}`);
    return ids.get(id)!;
  };
  return JSON.parse(
    JSON.stringify(value).replaceAll(
      /"(id|nodeId)":"([^"]+)"|id=\\"([^"\\]+)\\"/g,
      (match, key, json, xml) => (key ? `"${key}":"${rename(json)}"` : `id=\\"${rename(xml)}\\"`),
    ),
  );
};

let dir: string;
let workerPath: string;
let pool: HeadlessEditorPool;

const inline = (job: HeadlessEditorJob) => runHeadlessEditorJob(job);

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'headless-editor-worker-'));
  const fileParseWorkerPath = await buildFileParseWorker({ outdir: path.join(dir, 'artifact') });
  workerPath = path.join(path.dirname(fileParseWorkerPath), 'headlessEditorWorker.mjs');
  pool = createHeadlessEditorPool({ workerPath });
}, BUILD_TIMEOUT_MS);

afterAll(async () => {
  await pool?.close();
  await rm(dir, { force: true, recursive: true });
});

describe('headless editor worker', () => {
  it('converts Markdown exactly as the request thread does', async () => {
    const job = { content: MARKDOWN, kind: 'markdownToSnapshot' } as const;

    const [inThread, inWorker] = [await inline(job), await pool.run(job)];

    expect(inWorker.content).toBe(inThread.content);
    expect(canonicalIds(inWorker.editorData)).toEqual(canonicalIds(inThread.editorData));
    expect(JSON.stringify(inWorker.editorData)).toContain('"listHeading":"h2"');
  });

  it('exports stored editor data exactly as the request thread does', async () => {
    const { editorData } = await inline({ content: MARKDOWN, kind: 'markdownToSnapshot' });
    const job = {
      kind: 'editorDataToSnapshot',
      params: { editorData, litexml: true },
    } as const;

    expect(await pool.run(job)).toEqual(await inline(job));
  });

  it('recovers from Markdown when the editor data is unusable, as the request thread does', async () => {
    const job = {
      kind: 'editorDataToSnapshot',
      params: { editorData: { type: 'doc' }, fallbackContent: MARKDOWN },
    } as const;

    const [inThread, inWorker] = [await inline(job), await pool.run(job)];

    expect(inWorker.recoveredFromMarkdown).toBe(true);
    expect(canonicalIds(inWorker)).toEqual(canonicalIds(inThread));
  });

  it('applies LiteXML edits exactly as the request thread does', async () => {
    const { editorData, litexml } = await inline({
      kind: 'editorDataToSnapshot',
      params: {
        editorData: (await inline({ content: MARKDOWN, kind: 'markdownToSnapshot' })).editorData,
        litexml: true,
      },
    });
    const headingId = litexml!.match(/<h1 id="([^"]+)"/)![1];
    const job = {
      kind: 'applyLiteXML',
      params: {
        editorData,
        operations: [
          { action: 'modify', litexml: `<h1 id="${headingId}">Renamed notes</h1>` },
          { action: 'insert', afterId: headingId, litexml: '<p>Inserted paragraph</p>' },
        ],
      },
    } as const;

    const [inThread, inWorker] = [await inline(job), await pool.run(job)];

    expect(inWorker.content).toContain('# Renamed notes');
    expect(inWorker.content).toContain('Inserted paragraph');
    expect(canonicalIds(inWorker)).toEqual(canonicalIds(inThread));
  });

  it('rejects an edit the editor refuses with the same error as the request thread', async () => {
    const { editorData } = await inline({ content: MARKDOWN, kind: 'markdownToSnapshot' });
    const job = {
      kind: 'applyLiteXML',
      params: { editorData, operations: [{ action: 'remove', id: 'no-such-node' }] },
    } as const;

    const inThread = await inline(job).catch((error) => error);
    const inWorker = await pool.run(job).catch((error) => error);

    expect(inWorker).toBeInstanceOf(AgentDocumentEditRejectedError);
    expect(inWorker.message).toBe(inThread.message);
  });

  it(
    'keeps the request thread responsive while a large page converts',
    async () => {
      const page = docsPage(300_000);
      let longestStall = 0;
      let last = performance.now();
      const ticker = setInterval(() => {
        const now = performance.now();
        longestStall = Math.max(longestStall, now - last);
        last = now;
      }, 5);

      const started = performance.now();
      const snapshot = await pool.run({ content: page, kind: 'markdownToSnapshot' });
      const elapsed = performance.now() - started;
      clearInterval(ticker);

      expect(snapshot.content).toContain('## Section 0');
      // The conversion takes seconds; on the request thread every timer would wait that long.
      expect(elapsed).toBeGreaterThan(1000);
      expect(longestStall).toBeLessThan(elapsed / 4);
    },
    LARGE_DOCUMENT_TEST_TIMEOUT_MS,
  );

  it(
    'terminates a conversion past its deadline and converts the next document',
    async () => {
      const page = docsPage(300_000);

      const timedOut = pool.run({ content: page, kind: 'markdownToSnapshot' }, { timeoutMs: 200 });
      await expect(timedOut).rejects.toBeInstanceOf(HeadlessEditorUnavailableError);
      await expect(timedOut).rejects.toMatchObject({ reason: 'timeout' });

      const next = await pool.run({ content: '# Next', kind: 'markdownToSnapshot' });
      expect(next.content.trim()).toBe('# Next');
    },
    LARGE_DOCUMENT_TEST_TIMEOUT_MS,
  );

  it(
    'reports a conversion that runs out of the thread heap limit',
    async () => {
      const smallPool = createHeadlessEditorPool({
        maxOldGenerationSizeMb: 32,
        timeoutMs: LARGE_DOCUMENT_TEST_TIMEOUT_MS,
        workerPath,
      });
      try {
        await expect(
          smallPool.run({ content: docsPage(300_000), kind: 'markdownToSnapshot' }),
        ).rejects.toMatchObject({ reason: 'out_of_memory' });
      } finally {
        await smallPool.close();
      }
    },
    LARGE_DOCUMENT_TEST_TIMEOUT_MS,
  );
});
