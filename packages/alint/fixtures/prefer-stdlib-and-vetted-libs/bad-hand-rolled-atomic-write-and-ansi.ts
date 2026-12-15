import { chmodSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';

// alint-expect
export function writeFileAtomically(filePath: string, content: string): void {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {}
    throw error;
  }
}

// alint-expect
export function stripAnsiCodes(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replaceAll(/\u001B\[[0-9;]*m/g, '');
}
