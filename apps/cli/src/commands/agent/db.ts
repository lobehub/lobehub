import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { text } from 'node:stream/consumers';

import { type Command, Option } from 'commander';
import pc from 'picocolors';

import {
  type AgentDatabaseSqlResult,
  type AgentDatabaseStatement,
  getAgentDatabaseApi,
} from '../../api/agentDatabase';
import { getTrpcClient } from '../../api/client';
import { outputJson, printTable, truncate } from '../../utils/format';
import { uploadFileBuffer } from '../../utils/uploadLocalFile';
import { resolveUrlBuilder, resourcePath } from '../resourceUrl';

interface CommonOptions {
  agent?: string;
  json?: boolean | string;
}

type DatabaseOptions = CommonOptions & { db?: string };
type SqlOptions = DatabaseOptions & { file?: string };

/** What the server accepts, checked before the upload. */
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
const MAX_CELL_WIDTH = 60;

const readSql = async (inline: string | undefined, file: string | undefined): Promise<string> => {
  if (inline !== undefined && file !== undefined) {
    throw new Error('Pass the SQL as an argument or with --file, not both.');
  }
  const source = file ?? (inline === '-' ? '-' : undefined);
  const sql =
    source === undefined
      ? inline
      : source === '-'
        ? await text(process.stdin)
        : await fs.promises.readFile(source, 'utf8');
  if (!sql?.trim()) throw new Error('No SQL. Pass it as an argument, with --file, or - for stdin.');
  return sql;
};

const toText = (value: unknown): string =>
  value === null || value === undefined
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);

/** As Postgres reads CSV: values are its own text already, an empty cell is NULL, `""` is an empty text. */
const csvCell = (value: unknown): string => {
  const cell = toText(value);
  return value === '' || /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
};

const toCsv = ({ fields, rows }: AgentDatabaseStatement): string =>
  [fields.map(csvCell), ...rows.map((row) => fields.map((field) => csvCell(row[field])))]
    .map((cells) => `${cells.join(',')}\n`)
    .join('');

/** Where `query -o` writes; checked before the SQL runs. */
const outputFile = (output: string, force?: boolean) => {
  const file = path.resolve(output);
  const extension = path.extname(file).toLowerCase();
  const format = (['csv', 'json'] as const).find((name) => extension === `.${name}`);
  if (!format) throw new Error('The output file must end in .csv or .json.');
  if (!force && fs.existsSync(file)) {
    throw new Error(`${file} exists. Pass --force to replace it, or -o for another name.`);
  }
  return { file, format };
};

/** Rows come keyed by column name, so of two columns with one name only the last one arrives. */
const repeatedField = ({ fields }: AgentDatabaseStatement) =>
  fields.find((field, index) => fields.indexOf(field) !== index);

const warn = (message: string) => console.error(pc.yellow(message));

const warnRepeated = ({ statements }: AgentDatabaseSqlResult) => {
  for (const statement of statements) {
    const twice = repeatedField(statement);
    if (twice !== undefined) {
      warn(`Several columns are named "${twice}"; only the last one is shown. Rename with AS.`);
    }
  }
};

const save = async (
  { file, format }: ReturnType<typeof outputFile>,
  { statements }: AgentDatabaseSqlResult,
) => {
  const results = statements.filter(({ fields }) => fields.length > 0);
  if (results.length !== 1) {
    throw new Error('Only the rows of a single SELECT can be saved to a file.');
  }
  const [result] = results;
  const twice = repeatedField(result);
  if (twice !== undefined) {
    throw new Error(`Two columns are named "${twice}". Rename one with AS; nothing was saved.`);
  }
  if (result.truncated) {
    throw new Error('The result is too large for one file; nothing was saved. Split it up.');
  }
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(
    file,
    format === 'csv' ? toCsv(result) : `${JSON.stringify(result.rows, null, 2)}\n`,
  );
  return { path: file, rowCount: result.rows.length };
};

const notReady = ({ name, status }: { name: string; status: string }) =>
  `Database "${name}" cannot be used right now (${status}).`;

const rows = (count: number) => `${count} ${count === 1 ? 'row' : 'rows'}`;

const printResult = ({ database, durationMs, ...result }: AgentDatabaseSqlResult) => {
  for (const { command, fields, rowCount, rows: shown, truncated } of result.statements) {
    if (fields.length === 0) {
      console.log(
        `${pc.green('✓')} ${command}${rowCount === null ? '' : ` ${pc.dim(rows(rowCount))}`}`,
      );
      continue;
    }
    if (shown.length > 0) {
      printTable(
        shown.map((row) => fields.map((field) => truncate(toText(row[field]), MAX_CELL_WIDTH))),
        fields,
      );
    }
    console.log(pc.dim(rows(rowCount ?? shown.length)));
    if (truncated) {
      console.log(
        pc.yellow(
          `Only the first ${shown.length} are shown. Save all of them with \`lh agent db query … -o rows.csv\`.`,
        ),
      );
    }
  }
  if (result.rollbackAvailable) console.log(pc.dim('A snapshot was taken first.'));
  console.log(pc.dim(`${database.name} · ${durationMs} ms`));
};

const databasesUrl = async (agentId: string) =>
  (await resolveUrlBuilder(await getTrpcClient()))(resourcePath.agentDatabases(agentId));

export function registerAgentDatabaseCommand(agent: Command) {
  const db = agent
    .command('db')
    .description('Use the hosted databases of an agent: look at tables, run SQL, import CSV files')
    .addHelpText(
      'after',
      `
In an agent's run the databases are those of that agent and of the project it works in.
Anywhere else, name the agent with --agent <id>. With several databases, name one with --db.

Examples:
  lh agent db create "CRM leads"
  lh agent db exec "CREATE TABLE leads (name text, city text)"
  lh agent db import leads.csv --table leads
  lh agent db query "SELECT city, count(*) FROM leads GROUP BY city"
  lh agent db query "SELECT * FROM leads" -o leads.csv`,
    );

  const command = (nameAndArgs: string, description: string) =>
    db
      .command(nameAndArgs)
      .description(description)
      .option('--agent <id>', 'Agent whose databases to use; in a run, that of the run')
      .option('--json [fields]', 'Output JSON');

  const databaseCommand = (nameAndArgs: string, description: string) =>
    command(nameAndArgs, description).option(
      '--db <name>',
      'Name or id of the database; needed when there are several',
    );

  const sqlCommand = (name: string, description: string) =>
    databaseCommand(`${name} [sql]`, description).option(
      '-f, --file <path>',
      'Read the SQL from a file, or - for stdin',
    );

  command('list', 'List the databases the agent can use, and those it could be linked to').action(
    async ({ agent: agentId, json }: CommonOptions) => {
      const result = await (await getAgentDatabaseApi(agentId)).list();
      if (json !== undefined) return outputJson(result, json);
      const { databases, linkable = [] } = result;
      if (databases.length === 0) console.log('No databases yet.');
      else {
        printTable(
          databases.map(({ description, id, name, status, via }) => [
            name,
            id,
            status,
            via.join(', '),
            truncate(description ?? '', MAX_CELL_WIDTH),
          ]),
          ['NAME', 'ID', 'STATUS', 'LINKED TO', 'DESCRIPTION'],
        );
      }
      if (linkable.length > 0) {
        console.log(
          `\nNot linked yet: ${linkable.map(({ name }) => name).join(', ')}. See \`lh agent db link\`.`,
        );
      }
    },
  );

  databaseCommand('schema', 'Print the tables of a database with their columns').action(
    async ({ agent: agentId, db: database, json }: DatabaseOptions) => {
      const result = await (await getAgentDatabaseApi(agentId)).schema({ database });
      if (json !== undefined) return outputJson(result, json);
      console.log(`${pc.bold(result.name)} ${pc.dim(`${result.dialect} · ${result.id}`)}`);
      if (result.status !== 'active') return warn(notReady(result));
      if (result.tables.length === 0) console.log('\nNo tables yet.');
      for (const { columns, name, schema } of result.tables) {
        console.log(`\n${pc.bold(schema === 'public' ? name : `${schema}.${name}`)}`);
        for (const column of columns) {
          console.log(
            `  ${column.name} ${pc.dim(column.type + (column.nullable ? '' : ' not null'))}`,
          );
        }
      }
    },
  );

  sqlCommand('query', 'Run read-only SQL; prints at most 200 rows, or saves all of them with -o')
    .option('-o, --output <file>', 'Save every row, up to 8 MB, to a .csv or .json file')
    .option('--force', 'Replace a file that is there')
    .action(
      async (
        inline: string | undefined,
        {
          agent: agentId,
          db: database,
          file,
          force,
          json,
          output,
        }: SqlOptions & { force?: boolean; output?: string },
      ) => {
        const target = output === undefined ? undefined : outputFile(output, force);
        const sql = await readSql(inline, file);
        const api = await getAgentDatabaseApi(agentId);
        const result = await api.query({ database, sql, ...(target && { saveAs: target.format }) });
        if (!target) {
          warnRepeated(result);
          return json === undefined ? printResult(result) : outputJson(result, json);
        }
        const saved = await save(target, result);
        if (json !== undefined) return outputJson(saved, json);
        console.log(`${pc.green('✓')} ${saved.path} ${pc.dim(rows(saved.rowCount))}`);
      },
    );

  const change = (name: string, method: 'execute' | 'write', description: string) =>
    sqlCommand(name, description).action(
      async (
        inline: string | undefined,
        { agent: agentId, db: database, file, json }: SqlOptions,
      ) => {
        const sql = await readSql(inline, file);
        const result = await (await getAgentDatabaseApi(agentId))[method]({ database, sql });
        warnRepeated(result);
        if (json !== undefined) return outputJson(result, json);
        printResult(result);
      },
    );

  change('write', 'write', 'Insert, update or delete rows; all of it is saved, or nothing');
  change('exec', 'execute', 'Create or alter tables and indexes; cannot drop or empty a table');

  databaseCommand('import <file>', 'Load a CSV file into a table that exists, up to 20 MB')
    .requiredOption('--table <name>', 'Table, or schema.table outside public')
    .addHelpText(
      'after',
      `
The file is UTF-8 and separated by commas. Its first line names columns of the table; columns
left out get their default and empty cells become NULL. All rows are loaded, or none.`,
    )
    .action(
      async (
        file: string,
        { agent: agentId, db: named, json, table }: DatabaseOptions & { table: string },
      ) => {
        if (/\.xlsx?$/i.test(file)) throw new Error('Save the sheet as a UTF-8 CSV file first.');
        const { size } = await fs.promises.stat(file);
        if (size > MAX_IMPORT_BYTES) {
          throw new Error('The file is larger than 20 MB. Split it and import the parts.');
        }
        const api = await getAgentDatabaseApi(agentId);
        // Before the upload, so that a wrong name leaves nothing behind.
        const schema = await api.schema({ database: named });
        if (schema.status !== 'active') throw new Error(notReady(schema));
        const { id: database, tables } = schema;
        const exists = tables.some(
          ({ name, schema }) =>
            table === `${schema}.${name}` || (schema === 'public' && table === name),
        );
        if (!exists) {
          throw new Error(
            `There is no table "${table}". Create it with \`lh agent db exec "CREATE TABLE …"\` first.`,
          );
        }
        const client = await getTrpcClient();
        // The same file uploaded twice under one name is one record, and the clean-up below would
        // then delete the copy the person keeps in their library: this upload has its own name.
        const uploaded = await uploadFileBuffer(
          client,
          {
            buffer: await fs.promises.readFile(file),
            fileName: `import-${randomUUID()}.csv`,
            fileType: 'text/csv',
          },
          // Kept out of the library and private, also in a workspace.
          { ref: { type: 'other' }, source: 'tool-result' },
        ).catch((error: Error) => {
          if (!error.message.includes('tokens are not accepted')) throw error;
          throw new Error(
            'This run may not upload files. Attach the CSV to the conversation, and import it with the importFile tool of Agent DB.',
            { cause: error },
          );
        });
        try {
          const result = await api.importFile({ database, fileId: uploaded.id, table });
          if (json !== undefined) return outputJson(result, json);
          console.log(
            `${pc.green('✓')} Imported ${rows(result.rowCount)} into ${pc.bold(table)} ${pc.dim(`${result.database.name} · ${result.durationMs} ms`)}`,
          );
        } finally {
          // It was uploaded only to be read once.
          await client.file.removeFile.mutate({ id: uploaded.id }).catch(() => {
            warn(`The uploaded copy could not be deleted: \`lh file delete ${uploaded.id}\`.`);
          });
        }
      },
    );

  command('create <name>', 'Create a database for the agent')
    .option('--description <text>', 'What it is for')
    .addOption(
      new Option(
        '--for <who>',
        'Who can use it: the agent, or every agent of the project of the run (default in a project)',
      ).choices(['agent', 'project']),
    )
    .action(
      async (
        name: string,
        options: CommonOptions & { description?: string; for?: 'agent' | 'project' },
      ) => {
        const { database } = await (
          await getAgentDatabaseApi(options.agent)
        ).create({ description: options.description, linkTo: options.for, name });
        if (options.json !== undefined) return outputJson(database, options.json);
        console.log(`${pc.green('✓')} Created ${pc.bold(database.name)} ${database.id}`);
        console.log(`  Linked to the ${database.via.join(' and the ')}.`);
      },
    );

  command('link', 'Show where the user links one of their existing databases to the agent').action(
    async ({ agent: agentId, json }: CommonOptions) => {
      const listed = await (await getAgentDatabaseApi(agentId)).list();
      const linkable = listed.linkable ?? [];
      const url = await databasesUrl(listed.agentId);
      if (json !== undefined) return outputJson({ linkable, url }, json);
      if (linkable.length === 0) return console.log('There is no other database to link.');
      printTable(
        linkable.map(({ description, id, name }) => [
          name,
          id,
          truncate(description ?? '', MAX_CELL_WIDTH),
        ]),
        ['NAME', 'ID', 'DESCRIPTION'],
      );
      console.log(
        `\nOnly the user can link one, on the Database page of the agent${url ? `:\n  ${url}` : '.'}`,
      );
    },
  );
}
