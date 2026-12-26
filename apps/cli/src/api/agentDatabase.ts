import { channelRunOperationId } from '../commands/goal/reads';
import { type AnyProcedure, isMissingChannelProcedure } from './channel';
import { getTrpcClient } from './client';

export interface AgentDatabase {
  description: string | null;
  dialect: string;
  id: string;
  name: string;
  status: string;
  /** Linked to the agent itself, to the project of the conversation, or both. */
  via: ('agent' | 'project')[];
}

export interface AgentDatabaseList {
  agentId: string;
  databases: AgentDatabase[];
  /** Databases of the user that the agent cannot use until they link them. */
  linkable?: { description: string | null; id: string; name: string }[];
}

export interface AgentDatabaseTable {
  columns: { name: string; nullable: boolean; type: string }[];
  name: string;
  schema: string;
}

export interface AgentDatabaseStatement {
  command: string;
  fields: string[];
  rowCount: number | null;
  rows: Record<string, unknown>[];
  truncated: boolean;
}

export interface AgentDatabaseSqlResult {
  database: { id: string; name: string };
  durationMs: number;
  /** After `exec`: whether a snapshot was taken first. */
  rollbackAvailable?: boolean;
  statements: AgentDatabaseStatement[];
}

export interface AgentDatabaseImportResult {
  columns: string[];
  database: { id: string; name: string };
  durationMs: number;
  rowCount: number;
  table: string;
}

interface DatabaseInput {
  /** Name or id; the server asks for it when the agent has several. */
  database?: string;
}

type SqlInput = DatabaseInput & { sql: string };

export interface AgentDatabaseApi {
  create: (input: {
    description?: string;
    linkTo?: 'agent' | 'project';
    name: string;
  }) => Promise<{ database: AgentDatabase }>;
  execute: (input: SqlInput) => Promise<AgentDatabaseSqlResult>;
  importFile: (
    input: DatabaseInput & { fileId: string; table: string },
  ) => Promise<AgentDatabaseImportResult>;
  list: () => Promise<AgentDatabaseList>;
  /**
   * `saveAs` returns every row instead of the first 200: for `csv` with each value as the text the
   * database prints, for `json` as JSON values.
   */
  query: (input: SqlInput & { saveAs?: 'csv' | 'json' }) => Promise<AgentDatabaseSqlResult>;
  schema: (input: DatabaseInput) => Promise<AgentDatabase & { tables: AgentDatabaseTable[] }>;
  write: (input: SqlInput) => Promise<AgentDatabaseSqlResult>;
}

export const AGENT_DATABASES_NOT_ENABLED_MESSAGE =
  'This server has no agent databases, or a version of them that this lh does not know.';

/**
 * The database procedures of a server. They are not part of every server, so the client does not
 * know their types. A run token names its own run; a person's login names it from the shell. Outside
 * a run, `agentId` says whose databases are meant.
 */
export const getAgentDatabaseApi = async (agentId?: string): Promise<AgentDatabaseApi> => {
  const client = await getTrpcClient();
  const { cli } = (
    client as unknown as { agentDatabase: { cli: Record<keyof AgentDatabaseApi, AnyProcedure> } }
  ).agentDatabase;
  const operationId = channelRunOperationId();
  const target = {
    agentId,
    run: operationId && {
      agentId: process.env.LOBEHUB_AGENT_ID?.trim() || undefined,
      operationId,
      topicId: process.env.LOBEHUB_TOPIC_ID?.trim() || undefined,
    },
  };

  const call = async <T>(request: Promise<unknown>): Promise<T> => {
    try {
      return (await request) as T;
    } catch (error) {
      if (!isMissingChannelProcedure(error)) throw error;
      throw new Error(AGENT_DATABASES_NOT_ENABLED_MESSAGE, { cause: error });
    }
  };

  return {
    create: (input) => call(cli.create.mutate({ ...target, ...input })),
    execute: (input) => call(cli.execute.mutate({ ...target, ...input })),
    importFile: (input) => call(cli.importFile.mutate({ ...target, ...input })),
    list: () => call(cli.list.query(target)),
    query: (input) => call(cli.query.mutate({ ...target, ...input })),
    schema: (input) => call(cli.schema.query({ ...target, ...input })),
    write: (input) => call(cli.write.mutate({ ...target, ...input })),
  };
};
