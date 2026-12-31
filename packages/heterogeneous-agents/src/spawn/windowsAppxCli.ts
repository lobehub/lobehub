import { execFile } from 'node:child_process';
import { platform } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFilePromise = promisify(execFile);

/**
 * Every MSIX/AppX package registered for the current user has a subkey here,
 * named by its package full name, holding a `PackageRootFolder` value.
 */
const APPX_REPOSITORY_KEY = String.raw`HKCU\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages`;

interface AppxBundledCli {
  /** Package name: the part of the package full name before the version. */
  packageName: string;
  /** The CLI's path inside the package root. */
  relativePath: string;
}

/**
 * Desktop apps shipped as Windows packages that carry an agent CLI inside.
 *
 * The Codex desktop app (package `OpenAI.Codex`) installs to
 * `C:\Program Files\WindowsApps\OpenAI.Codex_<version>_x64__<publisher>` and
 * only puts `app\resources` on its own process's PATH, never on the user or
 * system PATH. The folder name changes with every update, and a normal user
 * may not list `WindowsApps`, so the folder is found through the registry
 * rather than a fixed path or a directory listing.
 */
const APPX_BUNDLED_CLIS: Partial<Record<string, AppxBundledCli[]>> = {
  codex: [{ packageName: 'OpenAI.Codex', relativePath: String.raw`app\resources\codex.exe` }],
};

const PACKAGE_ROOT_FOLDER_VALUE =
  /^[^\S\n]*PackageRootFolder[^\S\n]+REG_(?:EXPAND_)?SZ[^\S\n]+(\S.*)$/im;

const compareVersionsDesc = (a: string, b: string): number => {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (right[i] || 0) - (left[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

/**
 * Package full names of `packageName` from `reg query <repository> /f … /k`,
 * newest version first. The output lists one key path per match plus a
 * localized summary line, so only key paths ending in `<packageName>_…` count.
 */
export const parseAppxPackageKeys = (stdout: string, packageName: string): string[] => {
  const prefix = `${packageName.toLowerCase()}_`;
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^HKEY_/i.test(line))
    .map((line) => line.slice(line.lastIndexOf('\\') + 1))
    .filter((fullName) => fullName.toLowerCase().startsWith(prefix))
    .sort((a, b) => compareVersionsDesc(a.split('_')[1] ?? '', b.split('_')[1] ?? ''));
};

const queryRegistry = async (args: string[]): Promise<string | undefined> => {
  try {
    const { stdout } = await execFilePromise('reg', ['query', ...args], {
      timeout: 3000,
      windowsHide: true,
    });
    return stdout;
  } catch {
    return undefined;
  }
};

const packageRootFolder = async (fullName: string): Promise<string> => {
  const stdout = await queryRegistry([
    `${APPX_REPOSITORY_KEY}\\${fullName}`,
    '/v',
    'PackageRootFolder',
  ]);
  const folder = stdout?.match(PACKAGE_ROOT_FOLDER_VALUE)?.[1]?.trim();
  if (folder) return folder;

  // Packages on the system drive live here; the registry normally says so.
  const programFiles =
    process.env.ProgramW6432 || process.env.ProgramFiles || String.raw`C:\Program Files`;
  return path.win32.join(programFiles, 'WindowsApps', fullName);
};

/**
 * Absolute paths of CLIs bundled in Windows desktop app packages installed for
 * the current user, newest package first. Empty off Windows, for agents with no
 * packaged app, and when the registry can't be read.
 */
export const findAppxBundledCliPaths = async (agentType: string): Promise<string[]> => {
  const bundled = APPX_BUNDLED_CLIS[agentType];
  if (platform() !== 'win32' || !bundled) return [];

  const paths: string[] = [];
  for (const { packageName, relativePath } of bundled) {
    const stdout = await queryRegistry([APPX_REPOSITORY_KEY, '/f', `${packageName}_`, '/k']);
    if (!stdout) continue;

    for (const fullName of parseAppxPackageKeys(stdout, packageName)) {
      paths.push(path.win32.join(await packageRootFolder(fullName), relativePath));
    }
  }
  return paths;
};
