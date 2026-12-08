import fs from 'node:fs';
import { buffer } from 'node:stream/consumers';

import {
  type ArtboardContent,
  artboardPagePath,
  formatArtboardResultLine,
  normalizeArtboardFilePath,
} from '@lobechat/types';
import type { Command } from 'commander';

import { getTrpcClient, type TrpcClient } from '../api/client';
import { resolveServerUrl } from '../settings';
import { confirm, outputJson } from '../utils/format';
import { registerArtboardCommentCommands } from './artboardComments';
import { registerArtboardOpsCommand } from './artboardOps';
import { pushArtboardDir, toLocalArtboardFile, writeArtboardFiles } from './artboardPush';
import { registerArtboardSkillCommand } from './artboardSkill';
import {
  type ArtboardSnapshotResult,
  describeSnapshotResult,
  snapshotArtboard,
} from './artboardSnapshot';
import { resolveUrlBuilder, resourcePath, withUrls } from './resourceUrl';

interface BoardLike {
  content: ArtboardContent;
  id: string;
  revision: number;
}

const resultLine = (artboard: BoardLike) =>
  formatArtboardResultLine({
    boardCount: artboard.content.boards.length,
    groupCount: artboard.content.groups.length,
    id: artboard.id,
    revision: artboard.revision,
  });

/**
 * The result line, then the board's own page in the app so a reply can link it. The id and
 * link come first in `--json` too: agents often cut that output with `| head`. The link is
 * best-effort: a run refused the workspace lookup still gets its result.
 */
const printBoard = async <T extends { artboard: BoardLike }>(
  client: TrpcClient,
  result: T,
  json?: boolean,
) => {
  const url = (await resolveUrlBuilder(client))(artboardPagePath(result.artboard.id));
  if (json) return outputJson({ id: result.artboard.id, ...(url && { url }), ...result });
  console.log(resultLine(result.artboard));
  if (url) console.log(`url: ${url}`);
};

const parseOps = (value?: string) => {
  if (value === undefined) return undefined;
  const text = value.startsWith('@') ? fs.readFileSync(value.slice(1), 'utf8') : value;
  const ops = JSON.parse(text);
  if (!Array.isArray(ops)) throw new Error('--ops must be a JSON array of ops');
  return ops;
};

const parseFiles = (value?: string) => {
  if (value === undefined) return undefined;
  const text = value.startsWith('@') ? fs.readFileSync(value.slice(1), 'utf8') : value;
  const files = JSON.parse(text);
  if (!files || typeof files !== 'object' || Array.isArray(files))
    throw new Error('--files must be a JSON object of writes, edits and deletes');
  return files;
};

const FILES_HELP =
  'File changes applied before the ops: {"writes":[{"path","content"}],"edits":[{"path","oldText","newText"}],"deletes":[path]} as JSON, or @file.json';

const positiveInteger = (value: string) => {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new Error('Expected a positive integer');
  return result;
};

const topicId = () => process.env.LOBEHUB_TOPIC_ID || undefined;

const SNAPSHOT_HELP =
  'Do not screenshot the HTML pages (also LOBEHUB_ARTBOARD_SNAPSHOT=0). Screenshots need a local Chrome or Chromium and are skipped without one';

/**
 * Screenshot pages after a write so phones can show an image instead of loading each page.
 * Best-effort: it never fails the command that wrote the files.
 */
const takeSnapshots = async (
  client: TrpcClient,
  id: string,
  enabled: boolean,
  paths?: string[],
): Promise<ArtboardSnapshotResult | undefined> => {
  if (!enabled) return;
  // Stale boards too: a changed stylesheet or image, a new or resized board all leave one behind.
  const result = await snapshotArtboard(client.artboard, id, {
    paths,
    serverUrl: resolveServerUrl(),
    stale: true,
  });
  // Nothing captured and nothing failed (no browser, nothing to do): say nothing.
  return result.captured.length || result.failed.length ? result : undefined;
};

const printSnapshots = (result?: ArtboardSnapshotResult) => {
  if (!result) return;
  for (const line of describeSnapshotResult(result)) console.error(line);
};

export const registerArtboardCommand = (program: Command) => {
  const artboard = program
    .command('artboard')
    .description(
      'Lay out a requirement on a project artboard (same ops as the builtin-artboard tool)',
    );

  artboard
    .command('create')
    .description(
      'Create an artboard in this conversation (and its project, if any); --task links an existing task, otherwise a task is made when the board is finalized',
    )
    .requiredOption('--title <title>', 'Board title')
    .option('--description <text>', 'One line shown on the board card')
    .option('--task <task>', 'Existing task to link, by id or identifier such as PRJ-12')
    .option('--files <json>', FILES_HELP)
    .option(
      '--ops <json>',
      'Initial ops (addGroup, addBoard, addEdge, addRound, addPage, …) as a JSON array, or @file.json; shapes: lh artboard ops',
    )
    .option('--no-snapshot', SNAPSHOT_HELP)
    .option('--json', 'Print structured JSON')
    .action(
      async (options: {
        description?: string;
        files?: string;
        json?: boolean;
        ops?: string;
        snapshot: boolean;
        task?: string;
        title: string;
      }) => {
        const client = await getTrpcClient();
        const result = await client.artboard.create.mutate({
          description: options.description,
          files: parseFiles(options.files),
          ops: parseOps(options.ops),
          taskId: options.task,
          title: options.title,
          topicId: topicId(),
        });
        const snapshots = await takeSnapshots(client, result.artboard.id, options.snapshot);
        if (options.json) return printBoard(client, { ...result, snapshots }, true);
        await printBoard(client, result);
        printSnapshots(snapshots);
      },
    );

  artboard
    .command('update <id>')
    .description('Apply file changes and ops; everything applies or nothing does')
    .requiredOption('--revision <n>', 'Revision you last read', positiveInteger)
    .option('--files <json>', FILES_HELP)
    .option(
      '--ops <json>',
      'Ops (add/update/remove Board, Group, Page; addRound, updateRound; addEdge, removeEdge; setCheck) as a JSON array, or @file.json; shapes: lh artboard ops',
    )
    .option('--no-snapshot', SNAPSHOT_HELP)
    .option('--json', 'Print structured JSON')
    .action(
      async (
        id: string,
        options: {
          files?: string;
          json?: boolean;
          ops?: string;
          revision: number;
          snapshot: boolean;
        },
      ) => {
        if (options.files === undefined && options.ops === undefined)
          throw new Error('Pass --ops, --files or both');
        const client = await getTrpcClient();
        const result = await client.artboard.update.mutate({
          files: parseFiles(options.files),
          id,
          ops: parseOps(options.ops),
          revision: options.revision,
        });
        const snapshots = await takeSnapshots(client, id, options.snapshot);
        if (options.json) return printBoard(client, { ...result, snapshots }, true);
        await printBoard(client, result);
        printSnapshots(snapshots);
      },
    );

  artboard
    .command('read <id>')
    .description('Print the artboard and its revision')
    .option('--json', 'Print structured JSON')
    .action(async (id: string, options: { json?: boolean }) => {
      const client = await getTrpcClient();
      const result = await client.artboard.read.query({ id });
      await printBoard(client, result, options.json);
      if (!options.json) console.log(JSON.stringify(result.artboard.content, null, 2));
    });

  artboard
    .command('publish <id>')
    .description(
      'Publish the artboard as a public site anyone with the link can open; run again to update it',
    )
    .option('--json', 'Print structured JSON')
    .action(async (id: string, options: { json?: boolean }) => {
      const client = await getTrpcClient();
      const result = await client.artboard.publish.mutate({ id });
      if (options.json) return outputJson(result);
      console.log(`published ${result.url}`);
    });

  artboard
    .command('unpublish <id>')
    .description('Take the public site of the artboard offline')
    .action(async (id: string) => {
      const client = await getTrpcClient();
      await client.artboard.unpublish.mutate({ id });
      console.log(`unpublished ${id}`);
    });

  artboard
    .command('delete <id>')
    .description('Delete the artboard with its files, comments and public site; its task stays')
    .option('-y, --yes', 'Skip confirmation')
    .action(async (id: string, options: { yes?: boolean }) => {
      if (!options.yes && !(await confirm(`Delete artboard ${id}? This cannot be undone.`))) return;
      const client = await getTrpcClient();
      await client.artboard.delete.mutate({ id });
      console.log(`deleted ${id}`);
    });

  artboard
    .command('push <id> <dir>')
    .description(
      'Upload the HTML pages, styles and images under <dir> as files of the artboard; unchanged files are skipped',
    )
    .option('--prune', 'Also delete artboard files that are not in <dir>')
    .option('--no-snapshot', SNAPSHOT_HELP)
    .option('--json', 'Print structured JSON')
    .action(
      async (
        id: string,
        dir: string,
        options: { json?: boolean; prune?: boolean; snapshot: boolean },
      ) => {
        const client = await getTrpcClient();
        const result = await pushArtboardDir(client.artboard, id, dir, { prune: options.prune });
        // Even with nothing uploaded: a pruned stylesheet stales screenshots, and an earlier run
        // without a browser may have left some missing.
        const snapshots = await takeSnapshots(client, id, options.snapshot, result.uploaded);
        if (options.json) return outputJson({ ...result, ...(snapshots && { snapshots }) });
        console.log(
          `pushed ${result.uploaded.length} · unchanged ${result.unchanged.length} · deleted ${result.deleted.length}`,
        );
        for (const skipped of result.skipped)
          console.log(`skipped ${skipped}: not a file a board can serve`);
        printSnapshots(snapshots);
      },
    );

  const files = artboard
    .command('files')
    .description('List, read, write and remove artboard files');

  files
    .command('list <id>')
    .description('List the files of the artboard')
    .option('--json', 'Print structured JSON')
    .action(async (id: string, options: { json?: boolean }) => {
      const client = await getTrpcClient();
      const list = await client.artboard.listFiles.query({ id });
      if (options.json) return outputJson(list);
      for (const file of list) console.log(`${file.path}  ${file.size} B`);
    });

  files
    .command('read <id> <path>')
    .description('Print one text file of the artboard')
    .action(async (id: string, path: string) => {
      const client = await getTrpcClient();
      const file = await client.artboard.readFile.query({ id, path });
      if (file.content === undefined) throw new Error(`${file.path} is binary`);
      process.stdout.write(file.content);
    });

  files
    .command('write <id> <path>')
    .description('Write one file of the artboard from stdin, or from a local file with --from')
    .option('--from <file>', 'Local file to upload instead of stdin')
    .option('--no-snapshot', SNAPSHOT_HELP)
    .action(async (id: string, path: string, options: { from?: string; snapshot: boolean }) => {
      const normalized = normalizeArtboardFilePath(path);
      if (!normalized) throw new Error(`${path} is not a file a board can serve`);
      const bytes = options.from ? fs.readFileSync(options.from) : await buffer(process.stdin);
      const client = await getTrpcClient();
      await writeArtboardFiles(client.artboard, id, [toLocalArtboardFile(normalized, bytes)]);
      console.log(`wrote ${normalized}  ${bytes.byteLength} B`);
      printSnapshots(await takeSnapshots(client, id, options.snapshot, [normalized]));
    });

  artboard
    .command('snapshot <id> [paths...]')
    .description(
      'Screenshot HTML boards in a local Chrome so phones show an image; without paths, every board whose screenshot is missing or out of date',
    )
    .option('--json', 'Print structured JSON')
    .action(async (id: string, paths: string[], options: { json?: boolean }) => {
      const client = await getTrpcClient();
      const result = await snapshotArtboard(client.artboard, id, {
        ...(paths.length ? { paths } : { stale: true }),
        serverUrl: resolveServerUrl(),
      });
      if (options.json) return outputJson(result);
      if (result.skipped === 'no-browser')
        throw new Error('No Chrome or Chromium found; set LOBEHUB_CHROME_PATH to one');
      if (result.skipped) console.log(`nothing captured: ${result.skipped}`);
      for (const line of describeSnapshotResult(result)) console.log(line);
      if (result.failed.length) process.exitCode = 1;
    });

  files
    .command('rm <id> <paths...>')
    .description('Delete files of the artboard; boards that show one stay and wait for it again')
    .action(async (id: string, paths: string[]) => {
      const client = await getTrpcClient();
      await client.artboard.writeFiles.mutate({ files: { deletes: paths }, id });
      for (const path of paths) console.log(`deleted ${path}`);
    });

  artboard
    .command('list')
    .description(
      "List the artboards of the run's project, or of its conversation outside a project",
    )
    .option('--task <task>', 'Find the project through this task instead')
    .option('--json', 'Print structured JSON')
    .action(async (options: { json?: boolean; task?: string }) => {
      const client = await getTrpcClient();
      const boards = await client.artboard.list.query({ taskId: options.task, topicId: topicId() });
      const toUrl = await resolveUrlBuilder(client);
      if (options.json) return outputJson(withUrls(boards, toUrl, resourcePath.artboard));
      for (const board of boards)
        console.log(
          [
            board.id,
            board.title,
            board.phase,
            `revision ${board.revision}`,
            toUrl(resourcePath.artboard(board)),
          ]
            .filter(Boolean)
            .join('  '),
        );
    });
  registerArtboardCommentCommands(artboard);
  registerArtboardOpsCommand(artboard);
  registerArtboardSkillCommand(artboard);
};
