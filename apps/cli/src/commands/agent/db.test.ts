import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TRPCClientError } from '@trpc/client';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENT_DATABASES_NOT_ENABLED_MESSAGE } from '../../api/agentDatabase';
import { registerAgentDatabaseCommand } from './db';

const mocks = vi.hoisted(() => ({
  cli: {
    create: { mutate: vi.fn() },
    execute: { mutate: vi.fn() },
    importFile: { mutate: vi.fn() },
    list: { query: vi.fn() },
    query: { mutate: vi.fn() },
    schema: { query: vi.fn() },
    write: { mutate: vi.fn() },
  },
  removeFile: vi.fn(),
  uploadFileBuffer: vi.fn(),
}));

vi.mock('../../api/client', () => ({
  getTrpcClient: async () => ({
    agentDatabase: { cli: mocks.cli },
    file: { removeFile: { mutate: mocks.removeFile } },
  }),
}));
vi.mock('../../utils/uploadLocalFile', () => ({ uploadFileBuffer: mocks.uploadFileBuffer }));
vi.mock('../resourceUrl', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveUrlBuilder: async () => (link: string) => `https://app.test${link}`,
}));

const database = { id: 'db1', name: 'CRM' };
const select = (rows: Record<string, unknown>[], fields: string[], truncated = false) => ({
  database,
  durationMs: 5,
  statements: [{ command: 'SELECT', fields, rowCount: rows.length, rows, truncated }],
});

let folder: string;
let log: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
const printed = () => log.mock.calls.map(([line]: unknown[]) => line).join('\n');

const lh = async (...args: string[]) => {
  const program = new Command().exitOverride();
  registerAgentDatabaseCommand(program);
  for (const command of program.commands[0].commands) {
    command.exitOverride().configureOutput({ writeErr: () => {} });
  }
  await program.parseAsync(['node', 'lh', 'db', ...args]);
};

const write = (name: string, content: string) => {
  const file = path.join(folder, name);
  fs.writeFileSync(file, content);
  return file;
};

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of ['JWT', 'OPERATION_ID', 'AGENT_ID', 'TOPIC_ID']) {
    vi.stubEnv(`LOBEHUB_${name}`, '');
  }
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-db-'));
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  warned = vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.cli.query.mutate.mockResolvedValue(select([{ n: 1 }], ['n']));
  mocks.cli.schema.query.mockResolvedValue({
    ...database,
    status: 'active',
    tables: [
      { columns: [], name: 'leads', schema: 'public' },
      { columns: [], name: 'old', schema: 'archive' },
    ],
  });
  mocks.uploadFileBuffer.mockResolvedValue({ id: 'file_up' });
  mocks.removeFile.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  log.mockRestore();
  warned.mockRestore();
  fs.rmSync(folder, { force: true, recursive: true });
});

describe('lh agent db', () => {
  it('names the agent outside a run, and the run inside one', async () => {
    await lh('query', 'SELECT 1', '--agent', 'agt_1', '--db', 'CRM');
    expect(mocks.cli.query.mutate).toHaveBeenLastCalledWith({
      agentId: 'agt_1',
      database: 'CRM',
      run: undefined,
      sql: 'SELECT 1',
    });

    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op_1');
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agt_2');
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc_1');
    await lh('query', '--file', write('q.sql', 'SELECT 2'));
    expect(mocks.cli.query.mutate).toHaveBeenLastCalledWith({
      agentId: undefined,
      database: undefined,
      run: { agentId: 'agt_2', operationId: 'op_1', topicId: 'tpc_1' },
      sql: 'SELECT 2',
    });
  });

  it('says so when more rows matched than it prints', async () => {
    mocks.cli.query.mutate.mockResolvedValue(select([{ n: 1 }], ['n'], true));
    await lh('query', 'SELECT 1');
    expect(printed()).toContain('Only the first 1 are shown');
  });

  it('saves every row as CSV that Postgres reads back, telling NULL from an empty text', async () => {
    mocks.cli.query.mutate.mockResolvedValue(
      select(
        [
          { data: '{"a": 1}', name: 'A, "B"', note: null },
          { data: null, name: '', note: 'two\nlines' },
        ],
        ['name', 'note', 'data'],
      ),
    );
    const file = path.join(folder, 'out', 'rows.csv');
    await lh('query', 'SELECT 1', '-o', file);
    expect(mocks.cli.query.mutate).toHaveBeenCalledWith(expect.objectContaining({ saveAs: 'csv' }));
    expect(fs.readFileSync(file, 'utf8')).toBe(
      'name,note,data\n"A, ""B""",,"{""a"": 1}"\n"","two\nlines",\n',
    );

    await expect(lh('query', 'SELECT 1', '-o', file)).rejects.toThrow(/--force/);
    await expect(lh('query', 'SELECT 1', '-o', `${file}.xlsx`)).rejects.toThrow(/\.csv or \.json/);
    expect(mocks.cli.query.mutate).toHaveBeenCalledTimes(1);
  });

  it('warns when two columns share a name, as only one of them can be shown', async () => {
    mocks.cli.query.mutate.mockResolvedValue(select([{ id: 2 }], ['id', 'id']));
    for (const flags of [[], ['--json']]) await lh('query', 'SELECT 1', ...flags);
    expect(warned).toHaveBeenCalledTimes(2);
    expect(warned).toHaveBeenLastCalledWith(expect.stringContaining('named "id"'));
  });

  it('saves nothing when the file would be missing or mixing up data', async () => {
    const file = path.join(folder, 'rows.json');
    mocks.cli.query.mutate.mockResolvedValueOnce(select([{ id: 2 }], ['id', 'id']));
    await expect(lh('query', 'SELECT 1', '-o', file)).rejects.toThrow(/named "id"/);
    mocks.cli.query.mutate.mockResolvedValueOnce(select([{ id: 2 }], ['id'], true));
    await expect(lh('query', 'SELECT 1', '-o', file)).rejects.toThrow(/too large/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('runs changes with their own access', async () => {
    mocks.cli.write.mutate.mockResolvedValue({
      database,
      durationMs: 3,
      statements: [{ command: 'INSERT', fields: [], rowCount: 2, rows: [], truncated: false }],
    });
    mocks.cli.execute.mutate.mockResolvedValue({
      database,
      durationMs: 3,
      rollbackAvailable: true,
      statements: [{ command: 'CREATE', fields: [], rowCount: null, rows: [], truncated: false }],
    });
    await lh('write', 'INSERT …');
    expect(printed()).toContain('2 rows');
    await lh('exec', 'CREATE …');
    expect(printed()).toContain('A snapshot was taken first.');
    expect(mocks.cli.query.mutate).not.toHaveBeenCalled();
  });

  it('imports a CSV file and removes the upload, also when the import fails', async () => {
    const file = write('leads.csv', 'name\nAcme\n');
    mocks.cli.importFile.mutate.mockResolvedValueOnce({ database, durationMs: 9, rowCount: 1 });
    await lh('import', file, '--table', 'leads', '--db', 'CRM');
    expect(mocks.cli.importFile.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ database: 'db1', fileId: 'file_up', table: 'leads' }),
    );
    expect(printed()).toContain('Imported 1 row into');

    mocks.cli.importFile.mutate.mockRejectedValueOnce(new Error('Nothing was imported'));
    await expect(lh('import', file, '--table', 'archive.old')).rejects.toThrow(/Nothing/);
    expect(mocks.removeFile.mock.calls).toEqual([[{ id: 'file_up' }], [{ id: 'file_up' }]]);

    // Under its own name the upload is never merged with a copy in the library, which the
    // clean-up would then delete.
    const names = mocks.uploadFileBuffer.mock.calls.map(([, input]) => input.fileName);
    expect(new Set(names).size).toBe(2);
    for (const name of names) expect(name).not.toContain(path.basename(file));
  });

  it('keeps the upload out of the library, and says when it could not be deleted', async () => {
    const file = write('leads.csv', 'name\nAcme\n');
    mocks.cli.importFile.mutate.mockResolvedValue({ database, durationMs: 9, rowCount: 1 });
    mocks.removeFile.mockRejectedValueOnce(new Error('offline'));
    await lh('import', file, '--table', 'leads');
    expect(mocks.uploadFileBuffer).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      ref: { type: 'other' },
      source: 'tool-result',
    });
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('lh file delete file_up'));

    mocks.uploadFileBuffer.mockRejectedValueOnce(
      new Error('hetero-operation tokens are not accepted on this endpoint'),
    );
    await expect(lh('import', file, '--table', 'leads')).rejects.toThrow(/importFile tool/);
  });

  it('does not take a database that is not ready for an empty one', async () => {
    mocks.cli.schema.query.mockResolvedValue({ ...database, status: 'suspended', tables: [] });
    await lh('schema');
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('(suspended)'));
    expect(printed()).not.toContain('No tables');
    const file = write('leads.csv', 'name\nAcme\n');
    await expect(lh('import', file, '--table', 'leads')).rejects.toThrow(/suspended/);
  });

  it('uploads nothing for a table that is not there', async () => {
    const file = write('leads.csv', 'name\nAcme\n');
    for (const table of ['nope', 'old']) {
      await expect(lh('import', file, '--table', table)).rejects.toThrow(/no table/);
    }
    expect(mocks.uploadFileBuffer).not.toHaveBeenCalled();
  });

  it('leaves linking to the user, on the page of the agent', async () => {
    mocks.cli.list.query.mockResolvedValue({
      agentId: 'agt_1',
      databases: [],
      linkable: [{ description: null, id: 'db2', name: 'Sales' }],
    });
    await lh('link', '--agent', 'agt_1');
    expect(printed()).toContain('https://app.test/agent/agt_1/database');
    expect(printed()).toContain('Sales');
  });

  it('explains a server without agent databases', async () => {
    mocks.cli.list.query.mockRejectedValue(
      new TRPCClientError('No procedure found on path "agentDatabase.cli.list"', {
        result: { error: { data: { code: 'NOT_FOUND' } } } as any,
      }),
    );
    await expect(lh('list')).rejects.toThrow(AGENT_DATABASES_NOT_ENABLED_MESSAGE);
  });
});
