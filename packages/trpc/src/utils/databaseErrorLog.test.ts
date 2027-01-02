import { inspect } from 'node:util';

import { TRPCError } from '@trpc/server';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';

import { toLoggableDatabaseError } from './databaseErrorLog';

const SECRET = 'user secret message';

const failedInsert = (driver: Record<string, unknown>, content = SECRET) =>
  new TRPCError({
    cause: new DrizzleQueryError(
      'insert into "messages" ("id", "content") values ($1, $2)',
      ['msg_1', content],
      Object.assign(new Error('duplicate key value violates unique constraint'), driver),
    ),
    code: 'INTERNAL_SERVER_ERROR',
  });

const uniqueViolation = {
  code: '23505',
  constraint: 'messages_pkey',
  detail: 'Key (id)=(msg_1) already exists.',
  table: 'messages',
};

describe('toLoggableDatabaseError', () => {
  it('keeps the statement, the driver diagnostics and the stack', () => {
    const printed = inspect(toLoggableDatabaseError(failedInsert(uniqueViolation)));

    expect(printed).toContain('Failed query: insert into "messages"');
    expect(printed).toContain('params: [2 bound values omitted]');
    expect(printed).toContain('messages_pkey');
    expect(printed).toContain('Key (id)=(msg_1) already exists.');
    expect(printed).toContain('databaseErrorLog.test.ts');
  });

  it('drops the bound values from every level of the chain', () => {
    const printed = inspect(toLoggableDatabaseError(failedInsert(uniqueViolation)), {
      depth: 10,
      showHidden: true,
    });

    expect(printed).not.toContain(SECRET);
  });

  it('drops a rejected row that Postgres prints in the detail', () => {
    const error = failedInsert({
      code: '23502',
      detail: `Failing row contains (msg_1, ${SECRET})`,
    });

    expect(inspect(toLoggableDatabaseError(error))).not.toContain(SECRET);
  });

  it('stays small whatever the statement carried', () => {
    const error = failedInsert(uniqueViolation, 'x'.repeat(3_000_000));

    expect(inspect(toLoggableDatabaseError(error)).length).toBeLessThan(20_000);
  });

  it('leaves the original error as it is', () => {
    const error = failedInsert(uniqueViolation);
    toLoggableDatabaseError(error);

    expect(error.message).toContain(SECRET);
  });

  it('returns errors without a failed query unchanged', () => {
    const error = new TRPCError({ cause: new Error('boom'), code: 'INTERNAL_SERVER_ERROR' });

    expect(toLoggableDatabaseError(error)).toBe(error);
    expect(toLoggableDatabaseError(undefined)).toBeUndefined();
  });
});
