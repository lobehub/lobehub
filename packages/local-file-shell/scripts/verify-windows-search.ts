/**
 * Real-Windows verification for the PowerShell content search backend.
 *
 * The unit tests in `src/fileSearch/impl/__tests__/windows.test.ts` mock `execa`, so they
 * assert the command the impl builds but never run it. Three things can ONLY be verified
 * against a real Windows PowerShell:
 *
 * 1. Output encoding — Windows PowerShell writes stdout in the system ANSI code page,
 *    while the pipe is decoded as UTF-8. Without an explicit `[Console]::OutputEncoding`
 *    every non-ASCII filename arrives as mojibake, `stat()` throws, and
 *    `processFilePaths` swallows it, so a directory full of matches answers "no files".
 * 2. `-Path` vs `-LiteralPath` — `-Path` evaluates its value as a wildcard expression, so
 *    a directory named `[v2] builds` matches nothing and exits 0 with empty output.
 * 3. Single-quote interpolation — a `'` in the path ends the quoted literal and the whole
 *    call fails with a parser error.
 *
 * Deliberately dependency-free (only `node:*` + this package's own `fileSearch` impl) so
 * CI can run it with just bun + checkout, skipping a full monorepo install. Mirrors
 * `verify-windows-shell.ts`.
 *
 * Usage: bun run packages/local-file-shell/scripts/verify-windows-search.ts
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

if (process.platform !== 'win32') {
  console.log('⏭  Skipped: this verification only runs on Windows.');
  process.exit(0);
}

let failed = 0;

const check = (name: string, ok: boolean, detail: string) => {
  if (!ok) failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}`);
  console.log(`   ${detail}`);
};

/**
 * The exact command shape `searchWithPowerShell` builds. Kept here rather than imported
 * so the verification stays dependency-free; `windows.test.ts` pins the impl to this shape.
 */
const buildSearchCommand = (searchDir: string, keyword: string, limit = 30) => {
  const quote = (value: string) => value.replaceAll("'", "''");
  return `
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
        Get-ChildItem -LiteralPath '${quote(searchDir)}' -Filter '*${quote(keyword)}*' -Recurse -File -Depth 10 -ErrorAction SilentlyContinue |
        Select-Object -First ${limit} -ExpandProperty FullName
      `;
};

/** Same command without the encoding preamble, to show what it fixes. */
const buildUnencodedCommand = (searchDir: string, keyword: string) => {
  const quote = (value: string) => value.replaceAll("'", "''");
  return `
        Get-ChildItem -LiteralPath '${quote(searchDir)}' -Filter '*${quote(keyword)}*' -Recurse -File -Depth 10 -ErrorAction SilentlyContinue |
        Select-Object -First 30 -ExpandProperty FullName
      `;
};

const runPowerShell = (command: string): Promise<{ err: string; exit: number; out: string }> =>
  new Promise((resolve) => {
    const child = spawn('powershell', ['-NoProfile', '-Command', command], {
      env: process.env,
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
    child.on('error', () => resolve({ err: err.trim(), exit: -1, out: out.trim() }));
    child.on('close', (code) => resolve({ err: err.trim(), exit: code ?? -1, out: out.trim() }));
  });

const lines = (stdout: string) => stdout.split(/\r?\n/).filter(Boolean);

const exists = async (candidate: string) => {
  try {
    await fs.lstat(candidate);
    return true;
  } catch {
    return false;
  }
};

// Not under os.tmpdir() alone: the impl excludes AppData\Local\Temp on Windows, so the
// fixture lives next to the script's cwd instead.
const fixtureRoot = path.join(process.cwd(), '.verify-windows-search');
await fs.rm(fixtureRoot, { force: true, recursive: true });

try {
  // --- 1. Non-ASCII filenames survive the pipe ------------------------------

  {
    const dir = path.join(fixtureRoot, 'encoding');
    await fs.mkdir(dir, { recursive: true });

    const names = ['report-季度.txt', 'report-日本語.md', 'report-Ünïcödé.txt', 'report-😀.txt'];
    for (const name of names) await fs.writeFile(path.join(dir, name), 'x');

    const withFix = await runPowerShell(buildSearchCommand(dir, 'report'));
    const foundWithFix = lines(withFix.out);
    const statableWithFix = await Promise.all(foundWithFix.map((p) => exists(p)));

    check(
      'every non-ASCII match is stat()-able with the UTF-8 preamble',
      foundWithFix.length === names.length && statableWithFix.every(Boolean),
      `${statableWithFix.filter(Boolean).length}/${names.length} stat()-able of ${foundWithFix.length} returned`,
    );

    // The regression: without the preamble the same command still returns lines, but the
    // paths are mojibake that no longer resolve. Assert the failure mode, not just "differ".
    const withoutFix = await runPowerShell(buildUnencodedCommand(dir, 'report'));
    const foundWithoutFix = lines(withoutFix.out);
    const statableWithoutFix = await Promise.all(foundWithoutFix.map((p) => exists(p)));
    const brokenCount = statableWithoutFix.filter((ok) => !ok).length;

    check(
      'without the preamble the same search returns unusable paths (the reported bug)',
      brokenCount > 0,
      `${brokenCount} of ${foundWithoutFix.length} returned paths do not exist on disk`,
    );
  }

  // --- 2. Bracket directory -------------------------------------------------

  {
    const dir = path.join(fixtureRoot, '[v2] builds');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'alpha.txt'), 'x');

    const r = await runPowerShell(buildSearchCommand(dir, 'alpha'));
    check(
      '-LiteralPath finds a file under a bracket-named directory',
      lines(r.out).length === 1 && lines(r.out)[0].endsWith('alpha.txt'),
      `exit=${r.exit} found=${JSON.stringify(lines(r.out))}`,
    );
  }

  // --- 3. Single quote in the path and in the keyword -----------------------

  {
    const dir = path.join(fixtureRoot, "o'brien");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "alpha-o'brien.txt"), 'x');

    const byKeyword = await runPowerShell(buildSearchCommand(dir, "alpha-o'brien"));
    check(
      'a single quote in the path and keyword is escaped, not parsed as code',
      byKeyword.exit === 0 && lines(byKeyword.out).some((p) => p.endsWith("alpha-o'brien.txt")),
      `exit=${byKeyword.exit} err=${JSON.stringify(byKeyword.err.slice(0, 120))}`,
    );
  }

  // --- 4. ASCII control case ------------------------------------------------

  {
    const dir = path.join(fixtureRoot, 'plain');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'alpha.txt'), 'x');

    const r = await runPowerShell(buildSearchCommand(dir, 'alpha'));
    check(
      'plain ASCII paths still work (the preamble is not a regression)',
      r.exit === 0 && lines(r.out).length === 1,
      `exit=${r.exit} found=${JSON.stringify(lines(r.out))}`,
    );
  }
} finally {
  await fs.rm(fixtureRoot, { force: true, recursive: true });
}

console.log(`\n${failed === 0 ? 'All checks passed' : `${failed} check(s) failed`}`);
process.exit(failed === 0 ? 0 : 1);
