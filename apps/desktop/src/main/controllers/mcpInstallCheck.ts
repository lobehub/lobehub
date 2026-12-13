import { execFile } from 'node:child_process';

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

const PROBE_TIMEOUT_MS = 30_000;

/**
 * Run a program with an argv array. On Windows, npm/npx and many runtimes are
 * `.cmd` shims that cannot be spawned without a shell, so `viaShellOnWindows`
 * joins the arguments for cmd.exe. Callers must only pass tokens validated
 * against the patterns above, which contain no shell metacharacters or spaces.
 */
const runProgram = (
  file: string,
  args: string[],
  { viaShellOnWindows = false }: { viaShellOnWindows?: boolean } = {},
): Promise<ProbeOutput> =>
  new Promise((resolve, reject) => {
    const options = { timeout: PROBE_TIMEOUT_MS, windowsHide: true };
    const callback = (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
      if (error) return reject(error);
      resolve({ stderr: String(stderr ?? ''), stdout: String(stdout ?? '') });
    };

    if (viaShellOnWindows && process.platform === 'win32') {
      execFile([file, ...args].join(' '), { ...options, shell: true }, callback);
      return;
    }

    execFile(file, args, options, callback);
  });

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
      viaShellOnWindows: true,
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
        viaShellOnWindows: true,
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
        const { stdout } = await runProgram(pythonCommand, [
          '-c',
          `import ${moduleName}; print('Package installed')`,
        ]);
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
