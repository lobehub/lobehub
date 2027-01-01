import { writeFileSync } from 'node:fs';

import type { Client } from 'pg';

/** Loaded by every Node process of LobeHub before anything else. */
const CLOCK_FILE = '/app/.eval-clock.cjs';

/**
 * Put `Date` ahead by so many seconds, for this process. Timers and TLS keep the real clock, so the
 * certificate of a model vendor stays valid. Its source is written to a file: use nothing from outside.
 */
export const shiftDate = (seconds: number) => {
  const RealDate = Date;
  const realNow = RealDate.now;
  const now = () => realNow() + seconds * 1000;
  RealDate.now = now;
  // Not a subclass: a date made elsewhere, by structuredClone for one, stays an instance of Date.
  const ShiftedDate: DateConstructor = new Proxy(RealDate, {
    apply: () => new RealDate(now()).toString(),
    construct: (target, args, newTarget) =>
      Reflect.construct(
        target,
        args.length > 0 ? args : [now()],
        newTarget === ShiftedDate ? target : newTarget,
      ),
  });
  RealDate.prototype.constructor = ShiftedDate;
  globalThis.Date = ShiftedDate;
};

/** The environment for LobeHub to run `seconds` ahead of the real time. */
export const withClock = <T extends Record<string, string | undefined>>(
  env: T,
  seconds: number,
  file = CLOCK_FILE,
): T => {
  writeFileSync(file, `(${shiftDate})(${seconds});\n`);
  return { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --require ${file}`.trim() };
};

const DATABASE_CLOCKS = {
  clock_timestamp: 'VOLATILE',
  now: 'STABLE',
  statement_timestamp: 'STABLE',
  transaction_timestamp: 'STABLE',
};

/**
 * The same for the database, whose `now()` fills most of the timestamps. Functions of its own come
 * before the built-in ones for every later connection, so this has to run before the migrations do.
 */
export const shiftDatabaseClock = async (client: Pick<Client, 'query'>, seconds: number) => {
  for (const [name, volatility] of Object.entries(DATABASE_CLOCKS)) {
    await client.query(
      `CREATE OR REPLACE FUNCTION public.${name}() RETURNS timestamptz LANGUAGE sql ${volatility}
       AS $$ SELECT pg_catalog.${name}() + interval '${seconds} seconds' $$`,
    );
  }
  await client.query(
    `DO $$ BEGIN EXECUTE format(
       'ALTER DATABASE %I SET search_path = public, pg_catalog, %s',
       current_database(), current_setting('search_path')
     ); END $$`,
  );
};
