import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * MCP Install Check (local system) — extracted from McpCtr so the controller
 * stays under the 800-line source-layout limit. Pure dependency probing with
 * no controller state; same behavior as before the extraction.
 */

// ---------- MCP Install Check (local system) ----------

interface ProbeOutput {
  stderr: string;
  stdout: string;
}

/**
 * Dependency fields come from MCP manifests (marketplace or custom), so they are
 * only ever passed to the OS as argv, never as a shell command line.
 */

// A bare program name resolved via PATH: no path separators, no shell syntax.
const EXECUTABLE_NAME_RE = /^[\da-z][\w.+-]*$/i;
// The only arguments a dependency version probe may pass.
const VERSION_ARGS = new Set(['--version', '-version', '-v', '-V', 'version']);
// npm package name, optionally scoped.
const NPM_PACKAGE_RE = /^(?:@[\da-z][\w.~-]*\/)?[\da-z][\w.~-]*$/i;
// Python distribution name (PEP 508).
const PYTHON_PACKAGE_RE = /^[\da-z](?:[\w.-]*[\da-z])?$/i;
const PYTHON_COMMAND_RE = /^(?:python(?:\d+(?:\.\d+)*)?|py)$/i;
const PYTHON_MODULE_RE = /^[a-z_]\w*(?:\.[a-z_]\w*)*$/i;

// Tokens that cmd.exe passes through literally: no spaces, quotes, `%`, `^`, `&`, `|`, `<`, `>`, `(`, `)` or `!`.
const CMD_LITERAL_TOKEN_RE = /^[\w@./:=+~-]+$/;
// Inside double quotes cmd.exe still expands `%var%` (and `!var!` with delayed expansion).
const CMD_UNSAFE_IN_QUOTES_RE = /["!%]/;
const WINDOWS_SHIM_EXTENSIONS = ['.cmd', '.bat'];

const PROBE_TIMEOUT_MS = 30_000;
const PYTHON_IMPORT_PROBE =
  "import importlib, sys; importlib.import_module(sys.argv[1]); print('Package installed')";

const execFileAsync = (
  file: string,
  args: string[],
  extraOptions: { windowsVerbatimArguments?: boolean } = {},
): Promise<ProbeOutput> =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true, ...extraOptions },
      (error, stdout, stderr) => {
        if (error) return reject(error);
        resolve({ stderr: String(stderr ?? ''), stdout: String(stdout ?? '') });
      },
    );
  });

/**
 * Find a `.cmd` / `.bat` file named `name` on PATH. Returns its absolute path so
 * cmd.exe runs that file and never a cmd built-in with the same name.
 */
const findWindowsCmdShim = async (name: string): Promise<string | undefined> => {
  const dirs = (process.env.PATH ?? '').split(path.win32.delimiter).filter(Boolean);

  for (const dir of dirs) {
    if (!path.win32.isAbsolute(dir)) continue;

    for (const extension of WINDOWS_SHIM_EXTENSIONS) {
      const candidate = path.win32.join(dir, `${name}${extension}`);
      try {
        if ((await stat(candidate)).isFile()) return candidate;
      } catch {
        // not here
      }
    }
  }

  return undefined;
};

/**
 * Run a program with an argv array, without a shell.
 *
 * On Windows, npm/npx and similar tools are `.cmd` shims, which cannot be
 * spawned directly. With `cmdShimOnWindows`, a program that is not found as an
 * executable is retried only if a `.cmd` / `.bat` shim of that name exists on
 * PATH: cmd.exe is then given the shim's absolute path (so cmd built-ins such as
 * `mkdir` are never reached) and cmd-literal arguments only.
 */
const runProgram = async (
  file: string,
  args: string[],
  { cmdShimOnWindows = false }: { cmdShimOnWindows?: boolean } = {},
): Promise<ProbeOutput> => {
  try {
    return await execFileAsync(file, args);
  } catch (error) {
    const notFound = (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
    if (!cmdShimOnWindows || process.platform !== 'win32' || !notFound) throw error;
    if (![file, ...args].every((token) => CMD_LITERAL_TOKEN_RE.test(token))) throw error;

    const shim = await findWindowsCmdShim(file);
    if (!shim || CMD_UNSAFE_IN_QUOTES_RE.test(shim)) throw error;

    const command = [`"${shim}"`, ...args].join(' ');
    return execFileAsync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
      windowsVerbatimArguments: true,
    });
  }
};

/**
 * Turn a manifest `checkCommand` (e.g. `node --version`, `go version`) into an
 * argv pair. Anything other than `<program> <version flag>` is rejected.
 */
export const parseVersionCheckCommand = (
  command: unknown,
): { args: string[]; file: string } | undefined => {
  if (typeof command !== 'string') return undefined;

  const tokens = command.trim().split(/\s+/);
  if (tokens.length !== 2) return undefined;

  const [file, versionArg] = tokens;
  if (!EXECUTABLE_NAME_RE.test(file) || !VERSION_ARGS.has(versionArg)) return undefined;

  return { args: [versionArg], file };
};

const normalizePythonPackageName = (name: string) => name.toLowerCase().replaceAll(/[._-]+/g, '-');

export const getInstallInstructions = (installInstructions: any) => {
  if (!installInstructions) return undefined;

  let current: string | undefined;

  switch (process.platform) {
    case 'darwin': {
      current = installInstructions.macos;
      break;
    }
    case 'linux': {
      current = installInstructions.linux_debian || installInstructions.linux;
      break;
    }
    case 'win32': {
      current = installInstructions.windows;
      break;
    }
  }

  return { current, manual: installInstructions.manual };
};

export const checkSystemDependency = async (dependency: any) => {
  const checkCommand = dependency.checkCommand || `${dependency.name} --version`;

  try {
    const probe = parseVersionCheckCommand(checkCommand);
    if (!probe) throw new Error(`Unsupported dependency check command: ${checkCommand}`);

    const { stdout, stderr } = await runProgram(probe.file, probe.args, {
      cmdShimOnWindows: true,
    });

    if (stderr && !stdout) {
      return {
        error: stderr,
        installInstructions: getInstallInstructions(dependency.installInstructions),
        installed: false,
        meetRequirement: false,
        name: dependency.name,
        requiredVersion: dependency.requiredVersion,
      };
    }

    const output = String(stdout || '').trim();
    let version = output;

    if (dependency.versionParsingRequired) {
      const versionMatch = output.match(/V?(\d+(\.\d+)*)/i);
      if (versionMatch) version = versionMatch[0];
    }

    let meetRequirement = true;

    if (dependency.requiredVersion) {
      const currentVersion = String(version).replace(/^V/i, '');
      const currentNum = Number.parseFloat(currentVersion);

      const requirementMatch = String(dependency.requiredVersion).match(/([<=>]+)?(\d+(\.\d+)*)/);
      if (requirementMatch) {
        const [, operator = '=', requiredVersion] = requirementMatch;
        const requiredNum = Number.parseFloat(requiredVersion);
        switch (operator) {
          case '>=': {
            meetRequirement = currentNum >= requiredNum;
            break;
          }
          case '>': {
            meetRequirement = currentNum > requiredNum;
            break;
          }
          case '<=': {
            meetRequirement = currentNum <= requiredNum;
            break;
          }
          case '<': {
            meetRequirement = currentNum < requiredNum;
            break;
          }
          default: {
            meetRequirement = currentNum === requiredNum;
            break;
          }
        }
      }
    }

    return {
      installInstructions: getInstallInstructions(dependency.installInstructions),
      installed: true,
      meetRequirement,
      name: dependency.name,
      requiredVersion: dependency.requiredVersion,
      version,
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : 'Unknown error',
      installInstructions: getInstallInstructions(dependency.installInstructions),
      installed: false,
      meetRequirement: false,
      name: dependency.name,
      requiredVersion: dependency.requiredVersion,
    };
  }
};

export const checkPackageInstalled = async (installationMethod: string, details: any) => {
  if (installationMethod === 'npm') {
    const packageName = details?.packageName;
    if (typeof packageName !== 'string' || !NPM_PACKAGE_RE.test(packageName)) {
      return { installed: false };
    }

    // Only check global npm list - do NOT use npx as it may download packages
    try {
      const { stdout } = await runProgram('npm', ['list', '-g', packageName, '--depth=0'], {
        cmdShimOnWindows: true,
      });
      if (!stdout.includes('(empty)') && stdout.includes(packageName)) {
        return { installed: true };
      }
    } catch {
      // ignore - package not found in global list
    }

    // For npm packages, we don't require pre-installation
    // npx will handle downloading and running on-demand during actual MCP connection
    return { installed: false };
  }

  if (installationMethod === 'python') {
    const packageName = details?.packageName;
    if (typeof packageName !== 'string' || !PYTHON_PACKAGE_RE.test(packageName)) {
      return { installed: false };
    }

    const pythonCommand = details?.pythonCommand || 'python';
    if (typeof pythonCommand !== 'string' || !PYTHON_COMMAND_RE.test(pythonCommand)) {
      return { installed: false };
    }

    try {
      const { stdout } = await runProgram(pythonCommand, ['-m', 'pip', 'list']);
      const expected = normalizePythonPackageName(packageName);
      const listed = stdout
        .split(/\r?\n/)
        .some((line) => normalizePythonPackageName(line.trim().split(/\s+/)[0] ?? '') === expected);
      if (listed) return { installed: true };
    } catch {
      // ignore
    }

    const moduleName = packageName.replaceAll('-', '_');
    if (PYTHON_MODULE_RE.test(moduleName)) {
      try {
        // The module name is passed as data (sys.argv[1]), never as Python source.
        const { stdout } = await runProgram(pythonCommand, ['-c', PYTHON_IMPORT_PROBE, moduleName]);
        if (stdout.includes('Package installed')) return { installed: true };
      } catch {
        // ignore
      }
    }

    return { installed: false };
  }

  // manual or unknown
  return { installed: false };
};

export const checkDeployOption = async (option: any) => {
  const systemDependenciesResults = [];

  if (Array.isArray(option.systemDependencies) && option.systemDependencies.length > 0) {
    for (const dep of option.systemDependencies) {
      systemDependenciesResults.push(await checkSystemDependency(dep));
    }
  }

  const packageResult = await checkPackageInstalled(
    option.installationMethod,
    option.installationDetails,
  );
  const packageInstalled = Boolean((packageResult as any).installed);

  const allDependenciesMet = systemDependenciesResults.every((dep: any) => dep.meetRequirement);

  const configSchema = option.connection?.configSchema;
  const needsConfig = Boolean(
    configSchema &&
    ((Array.isArray(configSchema.required) && configSchema.required.length > 0) ||
      (configSchema.properties &&
        Object.values(configSchema.properties).some((prop: any) => prop.required === true))),
  );

  const connection = option.connection?.url
    ? { ...option.connection, type: 'http' }
    : { ...option.connection, type: 'stdio' };

  return {
    allDependenciesMet,
    configSchema,
    connection,
    isRecommended: option.isRecommended,
    needsConfig,
    packageInstalled,
    systemDependencies: systemDependenciesResults,
  };
};
