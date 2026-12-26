import type { ImporterEntryData, ImportPgDataStructure, ImportResultData } from '@lobechat/types';
import { and, eq, inArray } from 'drizzle-orm';

import { clampToolIdentifier } from '@/utils/clampToolIdentifier';
import { uuid } from '@/utils/uuid';

import * as EXPORT_TABLES from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { getUniqueViolation } from '../../utils/uniqueViolation';
import { buildWorkspaceWhere } from '../../utils/workspace';
import { DeprecatedDataImporterRepos } from './deprecated';

interface ImportResult {
  added: number;
  errors: number;
  skips: number;
  updated?: number;
}

type ConflictStrategy = 'skip' | 'override' | 'merge';

interface TableImportConfig {
  // Conflict resolution strategy
  conflictStrategy?: ConflictStrategy;
  // Field processing functions
  fieldProcessors?: {
    [field: string]: (value: any) => any;
  };
  // Whether to use composite key (no separate id field)
  isCompositeKey?: boolean;
  // Whether to preserve original ID
  preserveId?: boolean;
  // Relation field definitions
  relations?: {
    field: string;
    sourceField?: string;
    sourceTable: string;
  }[];
  // Self-reference fields
  selfReferences?: {
    field: string;
    sourceField?: string;
  }[];
  // Table name
  table: string;
  // Unique constraint fields
  uniqueConstraints?: string[];
  // Treat `uniqueConstraints` as ONE combined unique key (e.g. ai_models `(id, providerId)`)
  // instead of checking every field on its own.
  uniqueTogether?: boolean;
}

// Max values per `IN (...)` lookup; PostgreSQL caps a statement at 65,535 bind parameters.
const LOOKUP_CHUNK_SIZE = 5000;

// Import table configuration
const IMPORT_TABLE_CONFIG: TableImportConfig[] = [
  {
    conflictStrategy: 'merge',
    preserveId: true,
    // Special table, ID same as user ID
    table: 'userSettings',
    uniqueConstraints: ['id'],
  },
  {
    conflictStrategy: 'merge',
    isCompositeKey: true,
    table: 'userInstalledPlugins',
    uniqueConstraints: ['identifier'],
  },
  {
    conflictStrategy: 'skip',
    preserveId: true,
    table: 'aiProviders',
    uniqueConstraints: ['id'],
  },
  {
    conflictStrategy: 'skip',
    preserveId: true, // Need to preserve original ID
    relations: [
      {
        field: 'providerId',
        sourceTable: 'aiProviders',
      },
    ],
    table: 'aiModels',
    uniqueConstraints: ['id', 'providerId'],
    uniqueTogether: true,
  },
  {
    table: 'sessionGroups',
    uniqueConstraints: [],
  },
  {
    fieldProcessors: {
      slug: (value) => (value ? `${value}-${uuid().slice(0, 8)}` : null),
    },
    table: 'agents',
    uniqueConstraints: ['slug'],
  },
  {
    // Special processing for slug field
    fieldProcessors: {
      slug: (value) => `${value}-${uuid().slice(0, 8)}`,
    },
    relations: [
      {
        field: 'groupId',
        sourceTable: 'sessionGroups',
      },
    ],
    table: 'sessions',
    uniqueConstraints: ['slug'],
  },
  {
    relations: [
      {
        field: 'agentId',
        sourceTable: 'agents',
      },
      {
        field: 'sessionId',
        sourceTable: 'sessions',
      },
    ],
    table: 'topics',
  },
  {
    conflictStrategy: 'skip',
    isCompositeKey: true, // Uses composite primary key [agentId, sessionId]
    relations: [
      {
        field: 'agentId',
        sourceTable: 'agents',
      },
      {
        field: 'sessionId',
        sourceTable: 'sessions',
      },
    ],
    table: 'agentsToSessions',
    uniqueConstraints: ['agentId', 'sessionId'],
  },
  {
    relations: [
      {
        field: 'topicId',
        sourceTable: 'topics',
      },
    ],
    selfReferences: [
      {
        field: 'parentThreadId',
      },
    ],
    table: 'threads',
  },
  {
    relations: [
      {
        field: 'sessionId',
        sourceTable: 'sessions',
      },
      {
        field: 'topicId',
        sourceTable: 'topics',
      },
      {
        field: 'agentId',
        sourceTable: 'agents',
      },
      {
        field: 'threadId',
        sourceTable: 'threads',
      },
    ],
    selfReferences: [
      {
        field: 'parentId',
      },
      {
        field: 'quotaId',
      },
    ],
    table: 'messages',
  },
  {
    conflictStrategy: 'skip',
    fieldProcessors: {
      apiName: (value) => clampToolIdentifier(value),
      identifier: (value) => clampToolIdentifier(value),
    },
    preserveId: true, // Uses message ID as primary key
    relations: [
      {
        field: 'id',
        sourceTable: 'messages',
      },
    ],
    table: 'messagePlugins',
  },
  {
    isCompositeKey: true, // Uses composite primary key [messageId, chunkId]
    relations: [
      {
        field: 'messageId',
        sourceTable: 'messages',
      },
      {
        field: 'chunkId',
        sourceTable: 'chunks',
      },
    ],
    table: 'messageChunks',
  },
  {
    isCompositeKey: true, // Uses composite primary key [id, queryId, chunkId]
    relations: [
      {
        field: 'id',
        sourceTable: 'messages',
      },
      {
        field: 'queryId',
        sourceTable: 'messageQueries',
      },
      {
        field: 'chunkId',
        sourceTable: 'chunks',
      },
    ],
    table: 'messageQueryChunks',
  },
  // {
  //   relations: [
  //     {
  //       field: 'messageId',
  //       sourceTable: 'messages',
  //     },
  //     {
  //       field: 'embeddingsId',
  //       sourceTable: 'embeddings',
  //     },
  //   ],
  //   table: 'messageQueries',
  // },
  {
    conflictStrategy: 'skip',
    preserveId: true, // Uses message ID as primary key
    relations: [
      {
        field: 'id',
        sourceTable: 'messages',
      },
    ],
    table: 'messageTranslates',
  },
  // {
  //   conflictStrategy: 'skip',
  //   preserveId: true, // Uses message ID as primary key
  //   relations: [
  //     {
  //       field: 'id',
  //       sourceTable: 'messages',
  //     },
  //     {
  //       field: 'fileId',
  //       sourceTable: 'files',
  //     },
  //   ],
  //   table: 'messageTTS',
  // },
];

export class DataImporterRepos {
  private userId: string;
  private workspaceId?: string;
  private db: LobeChatDatabase;
  private deprecatedDataImporterRepos: DeprecatedDataImporterRepos;
  private idMaps: Record<string, Record<string, string>> = {};
  private conflictRecords: Record<string, { field: string; value: any }[]> = {};

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.db = db;
    this.deprecatedDataImporterRepos = new DeprecatedDataImporterRepos(db, userId, workspaceId);
  }

  importData = async (data: ImporterEntryData): Promise<ImportResultData> => {
    const results = await this.deprecatedDataImporterRepos.importData(data);
    return { results, success: true };
  };

  /**
   * Import PostgreSQL data
   */
  async importPgData(
    dbData: ImportPgDataStructure,
    conflictStrategy: ConflictStrategy = 'skip',
  ): Promise<ImportResultData> {
    const results: Record<string, ImportResult> = {};
    const { data } = dbData;

    // Initialize ID mapping table and conflict records
    this.idMaps = {};
    this.conflictRecords = {};

    try {
      await this.db.transaction(async (trx) => {
        // Import tables in configuration order
        for (const config of IMPORT_TABLE_CONFIG) {
          const { table: tableName } = config;

          // @ts-ignore
          const tableData = data[tableName];

          if (!tableData || tableData.length === 0) {
            continue;
          }

          // Use unified import method
          const result = await this.importTableData(trx, config, tableData, conflictStrategy);
          console.info(`imported table: ${tableName}, records: ${tableData.length}`);

          if (Object.values(result).some((value) => value > 0)) {
            results[tableName] = result;
          }
        }
      });

      return { results, success: true };
    } catch (error) {
      console.error('Import failed:', error);

      return {
        error: {
          details: this.extractErrorDetails(error),
          message: (error as any).message,
        },
        results,
        success: false,
      };
    }
  }

  /**
   * Extract detailed information from error
   */
  private extractErrorDetails(error: any) {
    const violation = getUniqueViolation(error);
    if (violation) {
      const match = violation.detail?.match(/Key \((.+?)\)=\((.+?)\) already exists/);
      if (match) {
        return {
          constraintType: 'unique',
          field: match[1],
          value: match[2],
        };
      }
    }

    return error.detail || 'Unknown error details';
  }

  /**
   * Ownership predicate for "does this row already exist" lookups, so they only ever see the
   * importing user's (or workspace's) rows. Without it, tables whose ids are public identifiers
   * (`ai_providers.id = 'openai'`, `ai_models.id = 'gpt-4o'`) would match every tenant's rows.
   */
  private buildOwnerFilter(table: any) {
    if ('workspaceId' in table && 'userId' in table) {
      return buildWorkspaceWhere(
        { includeTrashed: true, userId: this.userId, workspaceId: this.workspaceId },
        table as any,
      );
    }
    if ('userId' in table) return eq(table.userId, this.userId);

    // user_settings has no user_id column: its primary key *is* the user id
    if (table === EXPORT_TABLES.userSettings) return eq(table.id, this.userId);

    throw new Error('Import table has no ownership column, refusing to run an unscoped lookup');
  }

  /**
   * Run an `IN (...)` lookup in chunks. A single statement is limited to 65,535 bind parameters,
   * so one query over a large table's ids would fail (and abort the whole import transaction).
   */
  private async findManyInChunks<T>(
    values: unknown[],
    query: (chunk: unknown[]) => Promise<T[]>,
  ): Promise<T[]> {
    const rows: T[] = [];
    for (let i = 0; i < values.length; i += LOOKUP_CHUNK_SIZE) {
      const chunkRows = await query(values.slice(i, i + LOOKUP_CHUNK_SIZE));
      for (const row of chunkRows) rows.push(row);
    }
    return rows;
  }

  /**
   * Unified table data import function - Handles all types of tables
   */
  private async importTableData(
    trx: any,
    config: TableImportConfig,
    tableData: any[],

    _userConflictStrategy: ConflictStrategy,
  ): Promise<ImportResult> {
    const {
      table: tableName,
      preserveId,
      isCompositeKey = false,
      uniqueConstraints = [],
      conflictStrategy = 'override',
      uniqueTogether = false,
      fieldProcessors = {},
      relations = [],
      selfReferences = [],
    } = config;

    // @ts-ignore
    const table = EXPORT_TABLES[tableName];
    const result: ImportResult = { added: 0, errors: 0, skips: 0, updated: 0 };

    // Initialize ID mapping for this table
    if (!this.idMaps[tableName]) {
      this.idMaps[tableName] = {};
    }

    try {
      // Index the imported rows once so every lookup below is O(1) instead of a scan of
      // `tableData` per row (that was O(n²): ~70s of blocked event loop for a 100k-row table).
      // Keep the first occurrence, matching the `Array.find` semantics this replaced.
      const itemIndexById = new Map<any, number>();
      const itemIndexByClientId = new Map<any, number>();
      for (const [index, item] of tableData.entries()) {
        if (!itemIndexById.has(item.id)) itemIndexById.set(item.id, index);
        if (item.clientId && !itemIndexByClientId.has(item.clientId))
          itemIndexByClientId.set(item.clientId, index);
      }

      // Only the columns the matching below reads, so re-importing a large backup does not load
      // every existing row's full content (message bodies etc.) into memory.
      const lookupColumns = Object.fromEntries(
        ['id', 'clientId', ...uniqueConstraints]
          .filter((column) => column in table)
          .map((column) => [column, true]),
      );

      // 1. Find existing records (based on clientId and userId)
      let existingRecords: any[] = [];

      if ('clientId' in table && 'userId' in table) {
        const clientIds = [
          ...new Set(tableData.map((item) => item.clientId || item.id).filter(Boolean)),
        ];

        if (clientIds.length > 0) {
          const workspaceFilter =
            'workspaceId' in table
              ? buildWorkspaceWhere(
                  {
                    includeTrashed: true,
                    userId: this.userId,
                    workspaceId: this.workspaceId,
                  },
                  table as any,
                )
              : eq(table.userId, this.userId);
          existingRecords = await this.findManyInChunks(clientIds, (chunk) =>
            trx.query[tableName].findMany({
              columns: lookupColumns,
              where: and(workspaceFilter, inArray(table.clientId, chunk)),
            }),
          );
        }
      }

      // If need to preserve original ID, also check if ID already exists
      if (preserveId && !isCompositeKey) {
        const ids = [...new Set(tableData.map((item) => item.id).filter(Boolean))];
        if (ids.length > 0) {
          const idExistingRecords = await this.findManyInChunks(ids, (chunk) =>
            trx.query[tableName].findMany({
              columns: lookupColumns,
              where: and(this.buildOwnerFilter(table), inArray(table.id, chunk)),
            }),
          );

          // Merge into existing records set
          const knownIds = new Set(existingRecords.map((existing) => existing.id));
          existingRecords = [
            ...existingRecords,
            ...idExistingRecords.filter((record: any) => !knownIds.has(record.id)),
          ];
        }
      }

      result.skips = existingRecords.length;

      // 2. Establish ID mapping for existing records
      for (const record of existingRecords) {
        // Only non-composite key tables need ID mapping
        if (!isCompositeKey) {
          this.idMaps[tableName][record.id] = record.id;
          if (record.clientId) {
            this.idMaps[tableName][record.clientId] = record.id;
          }

          // Any other ID identifiers that may be used in records (earliest row matching either
          // the id or a non-empty clientId)
          const byId = itemIndexById.get(record.id);
          const byClientId = record.clientId ? itemIndexByClientId.get(record.clientId) : undefined;
          const originalIndex =
            byId === undefined
              ? byClientId
              : byClientId === undefined
                ? byId
                : Math.min(byId, byClientId);

          if (originalIndex !== undefined) {
            // Ensure original record ID also maps to database record ID
            this.idMaps[tableName][tableData[originalIndex].id] = record.id;
          }
        }
      }

      // 3. Filter out records that need to be inserted
      const existingClientIds = new Set(
        existingRecords.map((record) => record.clientId).filter(Boolean),
      );
      const existingRecordsById = new Map<any, any[]>();
      if (preserveId && !isCompositeKey) {
        for (const record of existingRecords) {
          const sameId = existingRecordsById.get(record.id);
          if (sameId) sameId.push(record);
          else existingRecordsById.set(record.id, [record]);
        }
      }

      const recordsToInsert = tableData.filter(
        (item) =>
          !existingClientIds.has(item.clientId || item.id) &&
          !existingRecordsById
            .get(item.id)
            ?.some(
              (record) =>
                !uniqueTogether ||
                uniqueConstraints.every((field) => record[field] === item[field]),
            ),
      );

      if (recordsToInsert.length === 0) {
        return result;
      }

      // 4. Prepare import data
      const preparedData = recordsToInsert.map((item) => {
        const originalId = item.id;

        // Process date fields
        const dateFields: any = {};
        if (item.createdAt) dateFields.createdAt = new Date(item.createdAt);
        if (item.updatedAt) dateFields.updatedAt = new Date(item.updatedAt);
        if (item.accessedAt) dateFields.accessedAt = new Date(item.accessedAt);

        // Create new record object
        let newRecord: any;

        // Decide how to process based on whether it's composite key and whether to preserve ID
        if (isCompositeKey) {
          // For composite key tables, don't include id field

          const { id: _, ...rest } = item;
          newRecord = {
            ...rest,
            ...dateFields,
            clientId: item.clientId || item.id,
            userId: this.userId,
            ...('workspaceId' in table ? { workspaceId: this.workspaceId ?? null } : {}),
          };
        } else {
          // Non-composite key table processing
          newRecord = {
            ...(preserveId ? item : { ...item, id: undefined }),
            ...dateFields,
            clientId: item.clientId || item.id,
            userId: this.userId,
            ...('workspaceId' in table ? { workspaceId: this.workspaceId ?? null } : {}),
          };
        }

        // Surrogate primary key (ai_providers / ai_models `_id`): never carry it over from the
        // export, otherwise importing a backup into another account collides on the primary key
        // of the source rows. Let the database generate a fresh one.
        if ('_id' in table) delete newRecord._id;

        // Apply field processors
        for (const field in fieldProcessors) {
          if (newRecord[field] !== undefined) {
            newRecord[field] = fieldProcessors[field](newRecord[field]);
          }
        }

        // Special table processing
        if (tableName === 'userSettings') {
          newRecord.id = this.userId;
        }

        // Process relation fields (foreign key references)
        for (const relation of relations) {
          const { field, sourceTable } = relation;

          if (newRecord[field] && this.idMaps[sourceTable]) {
            const mappedId = this.idMaps[sourceTable][newRecord[field]];

            if (mappedId) {
              newRecord[field] = mappedId;
            } else {
              // Cannot find mapping, set to null
              console.warn(
                `Could not find mapped ID for ${field}=${newRecord[field]} in table ${sourceTable}`,
              );
              newRecord[field] = null;
            }
          }
        }

        // Simplified processing of self-reference fields - directly set to null
        for (const selfRef of selfReferences) {
          const { field } = selfRef;
          if (newRecord[field] !== undefined) {
            newRecord[field] = null;
          }
        }

        return { newRecord, originalId };
      });

      // 5. Check unique constraints and apply conflict strategy
      for (const record of preparedData) {
        if (isCompositeKey && uniqueConstraints.length > 0) {
          // For composite key tables, treat all unique constraint fields as a combined condition
          const whereConditions = uniqueConstraints
            .filter((field) => record.newRecord[field] !== undefined)
            .map((field) => eq(table[field], record.newRecord[field]));

          // Add userId/workspaceId condition (if table has these fields)
          if ('userId' in table) {
            if ('workspaceId' in table) {
              whereConditions.push(
                buildWorkspaceWhere(
                  {
                    includeTrashed: true,
                    userId: this.userId,
                    workspaceId: this.workspaceId,
                  },
                  table as any,
                ),
              );
            } else {
              whereConditions.push(eq(table.userId, this.userId));
            }
          }

          if (whereConditions.length > 0) {
            const exists = await trx.query[tableName].findFirst({
              where: and(...whereConditions),
            });

            if (exists) {
              // Record conflict
              if (!this.conflictRecords[tableName]) this.conflictRecords[tableName] = [];
              this.conflictRecords[tableName].push({
                field: uniqueConstraints.join(','),
                value: uniqueConstraints
                  .map((field) => `${field}=${record.newRecord[field]}`)
                  .join(','),
              });

              // Apply conflict strategy
              switch (conflictStrategy) {
                case 'skip': {
                  record.newRecord._skip = true;
                  result.skips++;

                  // Key improvement: establish ID mapping even if skipped
                  if (!isCompositeKey) {
                    this.idMaps[tableName][record.originalId] = exists.id;
                    if (record.newRecord.clientId) {
                      this.idMaps[tableName][record.newRecord.clientId] = exists.id;
                    }
                  }
                  break;
                }
                case 'override': {
                  // No additional operation needed, will be overridden on insert
                  break;
                }
                case 'merge': {
                  // Merge data
                  await trx
                    .update(table)
                    .set(record.newRecord)
                    .where(and(...whereConditions));
                  record.newRecord._skip = true;
                  if (result.updated) result.updated++;
                  else {
                    result.updated = 1;
                  }
                  break;
                }
              }
            }
          }
        } else {
          // Process unique constraints (always scoped to the importing user / workspace).
          // `uniqueTogether` tables check all fields as ONE combined key.
          const checks = uniqueTogether
            ? [uniqueConstraints]
            : uniqueConstraints.map((field) => [field]);

          for (const fields of checks) {
            if (fields.length === 0 || fields.some((f) => !record.newRecord[f])) continue;

            const field = fields.join(',');
            const uniqueWhere = and(
              this.buildOwnerFilter(table),
              ...fields.map((f) => eq(table[f], record.newRecord[f])),
            );

            // Check if field value already exists
            const exists = await trx.query[tableName].findFirst({ where: uniqueWhere });

            if (exists) {
              // Record conflict
              if (!this.conflictRecords[tableName]) this.conflictRecords[tableName] = [];
              this.conflictRecords[tableName].push({
                field,
                value: fields.map((f) => record.newRecord[f]).join(','),
              });

              // Apply conflict strategy
              switch (conflictStrategy) {
                case 'skip': {
                  record.newRecord._skip = true;
                  result.skips++;

                  // Key improvement: establish ID mapping even if skipped
                  if (!isCompositeKey) {
                    this.idMaps[tableName][record.originalId] = exists.id;
                    if (record.newRecord.clientId) {
                      this.idMaps[tableName][record.newRecord.clientId] = exists.id;
                    }
                  }
                  break;
                }
                case 'override': {
                  // Apply field processor
                  for (const f of fields) {
                    if (f in fieldProcessors) {
                      record.newRecord[f] = fieldProcessors[f](record.newRecord[f]);
                    }
                  }
                  break;
                }

                case 'merge': {
                  // Merge data
                  await trx.update(table).set(record.newRecord).where(uniqueWhere);
                  record.newRecord._skip = true;
                  if (result.updated) result.updated++;
                  else {
                    result.updated = 1;
                  }
                  break;
                }
              }
            }
          }
        }
      }

      // Filter out records marked to be skipped
      const filteredData = preparedData.filter((record) => !record.newRecord._skip);

      // Clear temporary markers
      filteredData.forEach((record) => delete record.newRecord._skip);

      // 6. Batch insert data
      const BATCH_SIZE = 100;

      for (let i = 0; i < filteredData.length; i += BATCH_SIZE) {
        const batch = filteredData.slice(i, i + BATCH_SIZE).filter(Boolean);

        const itemsToInsert = batch.map((item) => item.newRecord);
        const originalIds = batch.map((item) => item.originalId);

        try {
          // Insert and return result
          const insertQuery = trx.insert(table).values(itemsToInsert);

          let insertResult;

          // Only non-composite key tables need to return ID
          if (!isCompositeKey) {
            const res = await insertQuery.returning();
            insertResult = res.map((item: any) => ({
              clientId: 'clientId' in item ? item.clientId : undefined,
              id: item.id,
            }));
          } else {
            await insertQuery;
            insertResult = itemsToInsert.map(() => ({})); // Create empty result to maintain count
          }

          result.added += insertResult.length;

          // Establish ID mapping relationship (only for non-composite key tables)
          if (!isCompositeKey) {
            for (const [j, newRecord] of insertResult.entries()) {
              const originalId = originalIds[j];
              this.idMaps[tableName][originalId] = newRecord.id;

              // Also ensure clientId can map to the correct ID
              const originalIndex = itemIndexById.get(originalId);
              const originalRecord =
                originalIndex === undefined ? undefined : tableData[originalIndex];
              if (originalRecord && originalRecord.clientId) {
                this.idMaps[tableName][originalRecord.clientId] = newRecord.id;
              }
            }
          }
        } catch (error) {
          console.error(`Error batch inserting ${tableName}:`, error);

          // Handle error and record
          const violation = getUniqueViolation(error);
          if (violation) {
            const match = violation.detail?.match(/Key \((.+?)\)=\((.+?)\) already exists/);
            if (match) {
              const conflictField = match[1];

              if (!this.conflictRecords[tableName]) this.conflictRecords[tableName] = [];
              this.conflictRecords[tableName].push({
                field: conflictField,
                value: match[2],
              });
            }
          }

          result.errors += batch.length;
        }
      }

      return result;
    } catch (error) {
      console.error(`Error importing table ${tableName}:`, error);
      result.errors = tableData.length;
      return result;
    }
  }
}
