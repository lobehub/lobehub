import { spawn as nodeSpawn } from 'node:child_process';
import os from 'node:os';

import type { ExecSessionOpenMessage, GatewayClient } from '@lobechat/device-gateway-client';

import { resolveAppPtyModule, resolveCliScript } from '@/modules/cliEmbedding';
import { createLogger } from '@/utils/logger';

const logger = createLogger('services:gatewayExecSession');

export interface ExecSessionServerAuth {
  serverUrl: string;
  token: string;
}

interface ServeExecSessionDeps {
  cliScript?: string;
  cwd?: string;
  execPath?: string;
  getServerAuth?: () => Promise<ExecSessionServerAuth | undefined>;
  ptyModulePath?: string;
  spawn?: typeof nodeSpawn;
}

/**
 * Serve one relayed exec session (`lh device exec` from an agent or a
 * terminal elsewhere) on this machine.
 *
 * The protocol lives in the CLI (`lh connect` serves it the same way), so the
 * app hands the `exec_session_open` frame to the `lh` it ships —
 * `lh device exec-serve` — instead of keeping a second copy here. That process
 * opens the relay socket, runs the commands and exits when the session ends.
 * The frame travels on stdin, so its tokens never show up in `ps`.
 */
export const serveExecSession = (
  gatewayUrl: string,
  request: ExecSessionOpenMessage,
  deps: ServeExecSessionDeps = {},
): void => {
  const spawn = deps.spawn ?? nodeSpawn;
  const cliScript = deps.cliScript ?? resolveCliScript();

  logger.info(`Serving exec session ${request.sessionId} through the embedded CLI`);

  try {
    // Finder/Dock-launched macOS apps inherit `/` as `process.cwd()`, which
    // would otherwise become the default working directory for relayed shell
    // commands when no `--cwd` is specified. Anchor `exec-serve` in `$HOME`
    // so it matches `lh device read` and co-located runs.
    const child = spawn(deps.execPath ?? process.execPath, [cliScript, 'device', 'exec-serve'], {
      cwd: deps.cwd ?? os.homedir(),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      logger.info(`[exec ${request.sessionId}] ${chunk.toString().trimEnd()}`);
    });
    child.once('error', (error) => {
      logger.error(`Exec session ${request.sessionId} failed to start: ${error.message}`);
    });
    child.once('exit', (code, signal) => {
      logger.info(`Exec session ${request.sessionId} ended (code=${code} signal=${signal})`);
    });

    child.stdin?.on('error', (error) => {
      logger.error(`Exec session ${request.sessionId} stdin failed: ${error.message}`);
    });
    const ptyModulePath = deps.ptyModulePath ?? resolveAppPtyModule();
    const writeStdin = (auth?: ExecSessionServerAuth) => {
      child.stdin?.end(
        JSON.stringify({
          ...(auth ? { accessToken: auth.token, serverUrl: auth.serverUrl } : {}),
          gatewayUrl,
          ptyModulePath,
          request,
        }),
      );
    };
    if (deps.getServerAuth) {
      void deps
        .getServerAuth()
        .catch(() => undefined)
        .then(writeStdin);
    } else {
      writeStdin();
    }
  } catch (error) {
    logger.error(`Exec session ${request.sessionId} failed to start: ${(error as Error).message}`);
  }
};

/** Serve every `exec_session_open` a gateway connection receives. */
export const serveExecSessionsOf = (
  client: GatewayClient,
  getServerAuth?: () => Promise<ExecSessionServerAuth | undefined>,
): void => {
  client.on('exec_session_open', (request) =>
    serveExecSession(client.getGatewayUrl(), request, getServerAuth ? { getServerAuth } : {}),
  );
};
