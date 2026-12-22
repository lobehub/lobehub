// @vitest-environment node
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  assertMigrationJournalApplied,
  findSkippedEntries,
  MigrationJournalMismatchError,
  readJournalEntries,
  resolveMode,
} from './journalGuard';

const migrationsFolder = path.join(__dirname, '../../packages/database/migrations');
const journal = readJournalEntries(migrationsFolder);
const whenOf = (prefix: string) => journal.find(({ tag }) => tag.startsWith(prefix))!.when;

type Rows = { rows: Record<string, unknown>[] };

/** A database whose migrations table holds these `created_at` values (or no table at all). */
const fakeDatabase =
  (createdAt: number[] | null) =>
  async (text: string): Promise<Rows> =>
    text.includes('to_regclass')
      ? { rows: [{ name: createdAt ? '"drizzle"."__drizzle_migrations"' : null }] }
      : { rows: (createdAt ?? []).map((value) => ({ created_at: String(value) })) };

describe('journalGuard', () => {
  it('reads every entry of the real journal', () => {
    expect(journal.length).toBeGreaterThan(250);
    expect(journal.every(({ when }) => Number.isFinite(when))).toBe(true);
  });

  it('passes a database that ran the whole journal, plus records it does not know', async () => {
    const applied = [...journal.map(({ when }) => when), 1_700_000_000_000];

    await expect(
      assertMigrationJournalApplied(fakeDatabase(applied), {
        defaultMode: 'error',
        migrationsFolder,
      }),
    ).resolves.toBeUndefined();
  });

  it('passes a fresh database and one without a migrations table', async () => {
    for (const createdAt of [[], null]) {
      await expect(
        assertMigrationJournalApplied(fakeDatabase(createdAt), {
          defaultMode: 'error',
          migrationsFolder,
        }),
      ).resolves.toBeUndefined();
    }
  });

  it('stops a database at the newest watermark that skipped older entries, as canary did', async () => {
    const skippedTags = ['0232', '0245'];
    const applied = journal
      .filter(({ tag }) => !skippedTags.some((prefix) => tag.startsWith(prefix)))
      .map(({ when }) => when);

    const error = await assertMigrationJournalApplied(fakeDatabase(applied), {
      defaultMode: 'error',
      migrationsFolder,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(MigrationJournalMismatchError);
    const { message, missing } = error as MigrationJournalMismatchError;
    expect(missing.map(({ when }: { when: number }) => when)).toEqual([
      whenOf('0232'),
      whenOf('0245'),
    ]);
    expect(message).toContain(journal.find(({ tag }) => tag.startsWith('0245'))!.tag);
    expect(message).toContain('MIGRATION_JOURNAL_CHECK=warn');
  });

  it('only warns in warn mode and skips the check when off', async () => {
    const applied = journal.slice(1).map(({ when }) => when);
    const log = vi.fn();

    await expect(
      assertMigrationJournalApplied(fakeDatabase(applied), {
        defaultMode: 'warn',
        log,
        migrationsFolder,
      }),
    ).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toContain(journal[0].tag);

    const query = vi.fn(fakeDatabase(applied));
    await assertMigrationJournalApplied(query, {
      defaultMode: 'error',
      env: { MIGRATION_JOURNAL_CHECK: 'off' },
      migrationsFolder,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('ignores entries newer than the watermark and unknown modes', () => {
    const entries = [
      { tag: 'a', when: 1 },
      { tag: 'b', when: 2 },
      { tag: 'c', when: 3 },
    ];

    expect(findSkippedEntries(entries, [1])).toEqual([]);
    expect(findSkippedEntries(entries, [1, 3])).toEqual([{ tag: 'b', when: 2 }]);
    expect(resolveMode('WARN', 'error')).toBe('warn');
    expect(resolveMode('loud', 'error')).toBe('error');
    expect(resolveMode(undefined, 'warn')).toBe('warn');
  });
});
