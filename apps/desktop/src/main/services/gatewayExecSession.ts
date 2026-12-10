import { spawn as nodeSpawn } from 'node:child_process';
<<<<<<< HEAD

import type { ExecSessionOpenMessage, GatewayClient } from '@lobechat/device-gateway-client';

import { resolveAppPtyModule, resolveCliScript } from '@/modules/cliEmbedding';
=======
import { createRequire } from 'node:module';
import path from 'node:path';

import type { ExecSessionOpenMessage, GatewayClient } from '@lobechat/device-gateway-client';
import { app } from 'electron';

import { resolveCliScript } from '@/modules/cliEmbedding';
>>>>>>> origin/main
import { createLogger } from '@/utils/logger';

const logger = createLogger('services:gatewayExecSession');

interface ServeExecSessionDeps {
  cliScript?: string;
  execPath?: string;
  ptyModulePath?: string;
  spawn?: typeof nodeSpawn;
}

/**
<<<<<<< HEAD
=======
 * The `@lydell/node-pty` this app ships (inside `app.asar`, native parts
 * unpacked). The embedded CLI sits outside that tree and cannot resolve it on
 * its own, so a PTY session would fail without this path.
 */
const resolveAppPtyModule = (): string | undefined => {
  try {
    return createRequire(path.join(app.getAppPath(), 'package.json')).resolve('@lydell/node-pty');
  } catch (error) {
    logger.warn(
      `node-pty not resolvable, exec sessions run without a PTY: ${(error as Error).message}`,
    );
    return undefined;
  }
};

/**
>>>>>>> origin/main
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
    const child = spawn(deps.execPath ?? process.execPath, [cliScript, 'device', 'exec-serve'], {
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
    child.stdin?.end(JSON.stringify({ gatewayUrl, ptyModulePath, request }));
  } catch (error) {
    logger.error(`Exec session ${request.sessionId} failed to start: ${(error as Error).message}`);
  }
};

/** Serve every `exec_session_open` a gateway connection receives. */
export const serveExecSessionsOf = (client: GatewayClient): void => {
  client.on('exec_session_open', (request) => serveExecSession(client.getGatewayUrl(), request));
};
