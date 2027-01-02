import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const PROGRAM = '/app/eval-local-system.cjs';
/** Where `local-system-runtime` leaves the folder. */
export const RUNTIME_DIR = '/tmp/lobehub-local-system';

interface Report {
  sharedObjects: string[];
}

/** The libraries this node has loaded, without the dynamic loader, which is among them. */
export const splitLibraries = (sharedObjects: string[]) => {
  const files = sharedObjects.filter((file) => file.startsWith('/') && /\.so(?:\.|$)/.test(file));
  const loader = files.find((file) => path.basename(file).startsWith('ld-'));
  if (!loader) throw new Error('This node has no dynamic loader.');
  return { libraries: files.filter((file) => file !== loader), loader };
};

/**
 * Put the local-system program in one folder with this node, its libraries and its loader. The task's
 * image may have no node and another libc, so the program brings all it needs:
 *
 *   ld.so --library-path lib node local-system.cjs
 */
export const exportRuntime = (dir = RUNTIME_DIR, program = PROGRAM) => {
  const { sharedObjects } = process.report.getReport() as unknown as Report;
  const { libraries, loader } = splitLibraries(sharedObjects);

  rmSync(dir, { force: true, recursive: true });
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  const files: [from: string, to: string, mode: number][] = [
    [process.execPath, 'node', 0o755],
    [loader, 'ld.so', 0o755],
    [program, 'local-system.cjs', 0o644],
    ...libraries.map((file): [string, string, number] => [
      file,
      `lib/${path.basename(file)}`,
      0o644,
    ]),
  ];
  for (const [from, to, mode] of files) {
    copyFileSync(from, path.join(dir, to));
    chmodSync(path.join(dir, to), mode);
  }
  return dir;
};
