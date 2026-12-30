import { createHash } from 'node:crypto';

import { Client } from 'pg';

/**
 * Statements kept per connection. Each one holds a parsed query and its plan in that Postgres
 * backend, and `IN ($1, …, $n)` yields a new text per list length, so the number is bounded.
 * Later statements simply run unnamed, as all of them did before.
 */
export const MAX_PREPARED_STATEMENTS = 256;

const READ_STATEMENT = /^\s*(?:select|with)\b/i;
/**
 * A condition on a row, topic or message id, which bounds what the query reads under any plan.
 *
 * Other reads, such as a user's topic list or usage statistics, stay unnamed. After five runs
 * Postgres settles on one plan for all parameters, sized for the average user; on an account with
 * 20,000 topics that plan took up to 3.5 times as long as one made for the account.
 */
const READS_BY_KEY = /"(?:id|topic_id|message_id)" (?:= \$\d|in \(\$\d)/;

/** Writes inside a `WITH`, and reads that lock rows (`FOR UPDATE`, `FOR SHARE`). */
const WRITES_OR_LOCKS = /\b(?:insert|update|delete|merge|for\s+(?:key\s+)?share)\b/i;

/**
 * Approximate (pgvector distance operators) and BM25 (pg_search) reads return what their plan
 * finds: an index scan and a sequential scan can give different rows or scores. They keep being
 * planned for their actual parameters.
 */
const PLAN_DEPENDENT_RESULT = /<=>|<->|<#>|<\+>|<~>|<%>|@@@|\bparadedb\.|\bpdb\./i;

/**
 * Raised before a named statement runs, when the server-side copy cannot be used. Reads have no
 * effects to repeat, so an unrelated error with the same code only fails a second time.
 */
const STALE_STATEMENT_CODES = new Set([
  // feature_not_supported: a migration changed the type of a selected column
  '0A000',
  // invalid_sql_statement_name: a pooler switched connections, or DISCARD ALL ran
  '26000',
  // duplicate_prepared_statement: another pooler client prepared it on this connection
  '42P05',
]);

const IN_FAILED_TRANSACTION = '25P02';

type QueryCallback = (error: unknown, result?: unknown) => void;

/**
 * A pg client that names its reads by key, so Postgres parses and plans a repeated query once per
 * connection. Only the plan is reused: every execution reads the current rows.
 */
export class PreparedStatementClient extends Client {
  private names = new Map<string, string>();
  /** Part of every name, so statements found stale are never referred to again. */
  private generation = 0;

  override query(config: any, values?: any, callback?: any): any {
    const name = this.statementName(config);
    if (!name) return super.query(config, values, callback);

    const done: QueryCallback | undefined = typeof values === 'function' ? values : callback;
    const params = typeof values === 'function' ? undefined : values;
    const result = this.queryNamed(config, name, params);
    if (!done) return result;

    result.then((value) => done(undefined, value), done);
  }

  private async queryNamed(config: any, name: string, values: unknown[] | undefined) {
    try {
      return await (super.query({ ...config, name }, values as any) as unknown as Promise<unknown>);
    } catch (error) {
      if (!STALE_STATEMENT_CODES.has((error as { code?: string }).code ?? '')) throw error;
      this.names.clear();
      this.generation += 1;

      try {
        return await (super.query(config, values as any) as unknown as Promise<unknown>);
      } catch (retryError) {
        // The failed statement aborted its transaction, so only the first error says why.
        throw (retryError as { code?: string }).code === IN_FAILED_TRANSACTION ? error : retryError;
      }
    }
  }

  private statementName(config: any): string | undefined {
    const text = config?.text;
    if (typeof text !== 'string' || config.name || typeof config.submit === 'function') return;

    const known = this.names.get(text);
    if (known) return known;
    if (this.names.size >= MAX_PREPARED_STATEMENTS) return;
    if (!READ_STATEMENT.test(text) || !READS_BY_KEY.test(text)) return;
    if (WRITES_OR_LOCKS.test(text)) return;
    if (PLAN_DEPENDENT_RESULT.test(text)) return;

    // Derived from the text alone: through a shared pooler connection, equal names are equal SQL.
    const name = `${createHash('sha256').update(text).digest('base64url')}_${this.generation}`;
    this.names.set(text, name);
    return name;
  }
}
