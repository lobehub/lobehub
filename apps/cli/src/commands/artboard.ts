import fs from 'node:fs';
import { buffer } from 'node:stream/consumers';

import {
  type ArtboardContent,
  artboardPagePath,
  checkArtboard,
  formatArtboardCheck,
  formatArtboardResultLine,
  normalizeArtboardFilePath,
} from '@lobechat/types';
import type { Command } from 'commander';

import { getTrpcClient, type TrpcClient } from '../api/client';
import { registerCommandWithAliases, registerGroupWithHiddenAliases } from '../utils/commandAlias';
import { confirm, outputJson } from '../utils/format';
import { registerArtboardCommentCommands } from './artboardComments';
import { registerArtboardOpsCommand } from './artboardOps';
import { pushArtboardDir, toLocalArtboardFile, writeArtboardFiles } from './artboardPush';
import { registerArtboardSkillCommand } from './artboardSkill';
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

/** What `lh artboard check` exits with while the agent still has errors to fix, as `adeck check` does. */
const CHECK_ISSUES_EXIT_CODE = 3;

/**
 * A write is saved even while the journey is unfinished: it takes several writes to build. Its
 * output says what still keeps the board from being finalized, and `check` is the gate.
 */
const printWrite = async <T extends { artboard: BoardLike }>(
  client: TrpcClient,
  result: T,
  json?: boolean,
) => {
  const report = checkArtboard(result.artboard.content);
  if (json) return printBoard(client, { ...result, check: report }, true);
  await printBoard(client, result);
  if (report.status !== 'issues') return;
  for (const line of formatArtboardCheck(result.artboard.content, report)) console.log(line);
  console.log(
    `Saved. Fix these before you hand the artboard over, then run lh artboard check ${result.artboard.id}.`,
  );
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
    .option('--json', 'Print structured JSON')
    .action(
      async (options: {
        description?: string;
        files?: string;
        json?: boolean;
        ops?: string;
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
        return printWrite(client, result, options.json);
      },
    );

  registerCommandWithAliases(
    artboard,
    'edit <id>',
    (cmd) =>
      cmd
        .description('Apply file changes and ops; everything applies or nothing does')
        .requiredOption('--revision <n>', 'Revision you last read', positiveInteger)
        .option('--files <json>', FILES_HELP)
        .option(
          '--ops <json>',
          'Ops (add/update/remove Board, Group, Page; addRound, updateRound; addEdge, removeEdge; setCheck) as a JSON array, or @file.json; shapes: lh artboard ops',
        )
        .option('--json', 'Print structured JSON')
        .action(
          async (
            id: string,
            options: { files?: string; json?: boolean; ops?: string; revision: number },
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
            return printWrite(client, result, options.json);
          },
        ),
    [{ nameAndArgs: 'update <id>' }],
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
    .command('check <id>')
    .description(
      'Check whether the artboard can be finalized: errors to fix (exit 3), warnings, and what waits for the user',
    )
    .option('--json', 'Print structured JSON')
    .action(async (id: string, options: { json?: boolean }) => {
      const client = await getTrpcClient();
      const { artboard: board } = await client.artboard.read.query({ id });
      const report = checkArtboard(board.content);
      if (options.json) outputJson({ id: board.id, ...report });
      else for (const line of formatArtboardCheck(board.content, report)) console.log(line);
      if (report.status === 'issues') process.exitCode = CHECK_ISSUES_EXIT_CODE;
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
    .option('--json', 'Print structured JSON')
    .action(async (id: string, dir: string, options: { json?: boolean; prune?: boolean }) => {
      const client = await getTrpcClient();
      const result = await pushArtboardDir(client.artboard, id, dir, { prune: options.prune });
      if (options.json) return outputJson(result);
      console.log(
        `pushed ${result.uploaded.length} · unchanged ${result.unchanged.length} · deleted ${result.deleted.length}`,
      );
      for (const skipped of result.skipped)
        console.log(`skipped ${skipped}: not a file a board can serve`);
    });

  registerGroupWithHiddenAliases(
    artboard,
    'file',
    'List, read, write and delete artboard files',
    (files) => {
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
        .description('Print one text file of the artboard, or save any file (images too) locally')
        .option('-o, --output <file>', 'Save the file here instead of printing it')
        .action(async (id: string, path: string, options: { output?: string }) => {
          const client = await getTrpcClient();
          const file = await client.artboard.readFile.query({ id, path });
          const bytes =
            'base64' in file ? Buffer.from(file.base64, 'base64') : Buffer.from(file.content);
          if (options.output) {
            fs.writeFileSync(options.output, bytes);
            console.log(`saved ${options.output}  ${bytes.byteLength} B`);
            return;
          }
          if ('base64' in file)
            throw new Error(
              `${file.path} is binary (${file.contentType}): save it with --output <file>`,
            );
          process.stdout.write(file.content);
        });

      files
        .command('write <id> <path>')
        .description('Write one file of the artboard from stdin, or from a local file with --from')
        .option('--from <file>', 'Local file to upload instead of stdin')
        .action(async (id: string, path: string, options: { from?: string }) => {
          const normalized = normalizeArtboardFilePath(path);
          if (!normalized) throw new Error(`${path} is not a file a board can serve`);
          const bytes = options.from ? fs.readFileSync(options.from) : await buffer(process.stdin);
          const client = await getTrpcClient();
          await writeArtboardFiles(client.artboard, id, [toLocalArtboardFile(normalized, bytes)]);
          console.log(`wrote ${normalized}  ${bytes.byteLength} B`);
        });

      files
        .command('delete <id> <paths...>')
        .alias('rm')
        .description(
          'Delete files of the artboard; boards that show one stay and wait for it again',
        )
        .action(async (id: string, paths: string[]) => {
          const client = await getTrpcClient();
          await client.artboard.writeFiles.mutate({ files: { deletes: paths }, id });
          for (const path of paths) console.log(`deleted ${path}`);
        });
    },
    ['files'],
  );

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
