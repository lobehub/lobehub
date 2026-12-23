import { exec } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

import { getCliWrapperDir } from '@/modules/cliEmbedding';
import { createLogger } from '@/utils/logger';

import { ControllerModule, IpcMethod } from './index';
import RemoteServerConfigCtr from './RemoteServerConfigCtr';

const logger = createLogger('controllers:CliCtr');

function normalizeServerUrl(url: string): string {
  return url.replace(/\/$/, '');
}

export interface BuildCliEnvOptions {
  injectAppSignIn?: boolean;
}

export default class CliCtr extends ControllerModule {
  static override readonly groupName = 'cli';

  /**
   * Build env overrides layered over `process.env` for running the embedded CLI:
   * prepends the bundled wrapper directory to `PATH` and injects Desktop sign-in
   * unless `options.injectAppSignIn` is `false` or `baseEnv` already sets `LOBEHUB_JWT`.
   */
  async buildCliEnv(
    baseEnv: Record<string, string> = {},
    options?: BuildCliEnvOptions,
  ): Promise<Record<string, string>> {
    const env: Record<string, string> = { ...baseEnv };

    // Windows spells it `Path`, and a second, differently-cased key next to it
    // would leave which one the child sees up to chance — reuse the existing key.
    const pathKey =
      Object.keys(baseEnv).find((key) => key.toUpperCase() === 'PATH') ??
      Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ??
      'PATH';
    const currentPath = baseEnv[pathKey] ?? process.env[pathKey];
    env[pathKey] = currentPath
      ? `${getCliWrapperDir()}${path.delimiter}${currentPath}`
      : getCliWrapperDir();

    const allowAppSignIn = options?.injectAppSignIn !== false;
    const hasCallerJwt = Object.hasOwn(baseEnv, 'LOBEHUB_JWT') && baseEnv.LOBEHUB_JWT !== undefined;
    const hasCallerJwtFile =
      Object.hasOwn(baseEnv, 'LOBEHUB_JWT_FILE') && baseEnv.LOBEHUB_JWT_FILE !== undefined;

    let injectedAppSignIn = false;
    if (allowAppSignIn && !hasCallerJwt) {
      const remoteCtr = this.app.getController(RemoteServerConfigCtr);
      if (remoteCtr) {
        const [token, serverUrl] = await Promise.all([
          remoteCtr.getAccessToken(),
          remoteCtr.getRemoteServerUrl(),
        ]);

        if (token && serverUrl) {
          env.LOBEHUB_JWT = token;
          env.LOBEHUB_SERVER = normalizeServerUrl(serverUrl);
          injectedAppSignIn = true;
          logger.debug('Injected LOBEHUB_JWT / LOBEHUB_SERVER for CLI command');
        }
      }
    }

    if (!hasCallerJwtFile && (injectedAppSignIn || hasCallerJwt || !allowAppSignIn)) {
      env.LOBEHUB_JWT_FILE = '';
    }

    return env;
  }

  /**
   * Quick CLI invocation for the settings page's "test CLI" box. Agent
   * `runCommand` calls do not come through here — they run in the regular
   * command runner (see `ShellCommandCtr.handleRunCommand`).
   */
  @IpcMethod()
  async runCliCommand(args: string): Promise<{ exitCode: number; stderr: string; stdout: string }> {
    const execAsync = promisify(exec);
    const wrapperDir = getCliWrapperDir();
    const cmd = process.platform === 'win32' ? 'lobehub.cmd' : 'lobehub';
    const wrapperPath = path.join(wrapperDir, cmd);

    const env = { ...process.env, ...(await this.buildCliEnv()) };

    try {
      const { stdout, stderr } = await execAsync(`"${wrapperPath}" ${args}`, {
        env,
        timeout: 15_000,
      });
      return { exitCode: 0, stderr, stdout };
    } catch (error: any) {
      return {
        exitCode: error.code ?? 1,
        stderr: error.stderr ?? '',
        stdout: error.stdout ?? String(error.message),
      };
    }
  }
}
