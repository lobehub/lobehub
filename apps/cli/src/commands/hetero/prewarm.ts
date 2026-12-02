import { randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import { AskUserBridge } from '@lobechat/heterogeneous-agents/askUser';
import { LobeBuiltinMcpServer } from '@lobechat/heterogeneous-agents/builtinMcp';
import {
  HETERO_PREWARM_CLAIM_READY_LINE,
  HETERO_PREWARM_MAX_LIFETIME_MS,
  HETERO_PREWARM_TTL_MS,
  type HeteroPrewarmIdentity,
  type HeteroPrewarmStdinMessage,
  runContextEnvFromIdentity,
} from '@lobechat/heterogeneous-agents/protocol';
import {
  type AgentPromptInput,
  type AgentStreamEvent,
  createPrewarmRunContext,
  spawnAgent,
} from '@lobechat/heterogeneous-agents/spawn';
import { isHeteroPermissionMode } from '@lobechat/types';

import { log } from '../../utils/logger';
import type { HeteroCliArgumentOptions } from './buildExtraArgs';
import { createLambdaImageUploader } from './lambdaImageUploader';
import { buildHeteroSpawnOptions, type ResolvedSpawnCommand } from './spawnOptions';

type AgentHandle = Awaited<ReturnType<typeof spawnAgent>>;

export interface PrewarmExecOptions extends HeteroCliArgumentOptions {
  command?: string;
  cwd?: string;
  /** Claude Code permission mode the run will be dispatched with: it shapes the argv. */
  prewarmPermissionMode?: string;
  /** How long to wait for a claim, in ms (default `HETERO_PREWARM_TTL_MS`). */
  prewarmTtlMs?: string;
  resume?: string;
}

/** A prewarmed wrapper after its claim: the run's identity is bound, its prompt not sent yet. */
export interface ClaimedPrewarm {
  askBridge: AskUserBridge;
  askMcpConfigPath: string;
  /** The id `askServer` serves the bridge under: unregister it with this one. */
  askOperationId: string;
  askServer: LobeBuiltinMcpServer;
  /** The bridge's events, stamped with the claimed run's operation. */
  bridgeEvents: () => AsyncIterable<AgentStreamEvent>;
  identity: HeteroPrewarmIdentity;
  /** The claim's input: the envelope a cold run reads from `--input-json -`. */
  input: unknown;
  resolvedCommand: ResolvedSpawnCommand;
  /**
   * Hand the waiting agent its first message. Resolves the handle a cold
   * `spawnAgent` would, its events stamped with the claimed run's operation.
   */
  start: (
    prompt: AgentPromptInput,
    options: { onRawStdout?: (chunk: Buffer) => void; signal: AbortSignal },
  ) => Promise<AgentHandle>;
}

/** Raw stdout seen before the claim; a raw dump (if any) is opened only then. */
const RAW_BUFFER_CAP = 2 * 1024 * 1024;

async function* restamp(
  events: AsyncIterable<AgentStreamEvent>,
  from: string,
  to: string,
): AsyncIterable<AgentStreamEvent> {
  for await (const event of events) {
    yield event.operationId === from ? { ...event, operationId: to } : event;
  }
}

const parseStdinMessage = (line: string): HeteroPrewarmStdinMessage | undefined => {
  try {
    const message = JSON.parse(line) as HeteroPrewarmStdinMessage;
    if (message?.type === 'keepalive') return message;
    if (
      message?.type === 'init' &&
      (message.systemPrompt === undefined || typeof message.systemPrompt === 'string')
    ) {
      return message;
    }
    if (
      message?.type === 'claim' &&
      typeof message.identity?.jwt === 'string' &&
      typeof message.identity.operationId === 'string' &&
      typeof message.identity.topicId === 'string' &&
      typeof message.identity.serverUrl === 'string'
    ) {
      return message;
    }
  } catch {
    // Not a message: ignored like any other noise on the channel.
  }
};

/**
 * Keep the host's own `lh` first on the agent's PATH.
 *
 * A spare's agent reads its run identity from files written at the claim,
 * which only an `lh` as new as the host's reads, so both hosts put their `lh`
 * first on the spare's PATH (`apps/cli/src/device/heteroPrewarm.ts`, Desktop's
 * `withEmbeddedCliEnv`). When the Claude Code binary was found only through
 * the login shell (a daemon or a Finder-launched Desktop), the spawn PATH puts
 * the login shell's entries ahead, and an older global `lh` there would ignore
 * those files and use the machine's own sign-in.
 */
export const keepHostLhFirst = (
  env: Record<string, string> | undefined,
  inheritedPath: string | undefined = process.env.PATH,
): void => {
  const hostLhDir = inheritedPath?.split(path.delimiter)[0];
  if (!env?.PATH || !hostLhDir) return;
  env.PATH = [hostLhDir, ...env.PATH.split(path.delimiter).filter((dir) => dir !== hostLhDir)].join(
    path.delimiter,
  );
};

/**
 * `lh hetero exec --prewarm`: start Claude Code before anyone sends a message,
 * then wait for the dispatcher to claim this wrapper for a run.
 *
 * Everything that does not depend on the run happens now: resolving the
 * binary, mounting the `lobe_cc` MCP server, and starting Claude Code with its
 * MCP servers connecting. Its first message is a promise. Claude Code's env
 * names files that receive the run's identity at claim (see
 * `createPrewarmRunContext`), and every event it emits carries a placeholder
 * operation id the claimed run's id replaces.
 *
 * Stdin carries JSON lines (`HeteroPrewarmStdinMessage`), an `init` first:
 * nothing starts before it, and a wrapper whose stdin opens otherwise exits.
 * Without a claim —
 * stdin ends, the wait or the lifetime cap runs out — Claude Code is stopped and the process
 * exits 0: nothing was ever reported to a server. The same happens when Claude
 * Code exits by itself before the claim, so a dispatcher never claims a dead
 * spare.
 *
 * Resolves once claimed, with this process's env set as a cold spawn's is,
 * after printing `HETERO_PREWARM_CLAIM_READY_LINE` for the dispatcher.
 */
export const waitForPrewarmClaim = async (options: PrewarmExecOptions): Promise<ClaimedPrewarm> => {
  if (options.type !== 'claude-code') throw new Error('--prewarm supports --type claude-code only');
  const placeholderOperationId = `prewarm-${randomUUID()}`;
  const ttlMs =
    Number(options.prewarmTtlMs) > 0 ? Number(options.prewarmTtlMs) : HETERO_PREWARM_TTL_MS;

  // Buffered: lines that arrive while nothing awaits them are kept, not lost.
  const stdinLines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const first = await stdinLines.next();
  const init = first.done ? undefined : parseStdinMessage(first.value);
  if (init?.type !== 'init') {
    log.info('Prewarmed agent got no init message, exiting');
    process.exit(0);
  }

  const askServer = new LobeBuiltinMcpServer();
  await askServer.start();
  const askBridge = askServer.registerOperation(
    placeholderOperationId,
    new AskUserBridge(placeholderOperationId, {
      identifier: 'claude-code',
      provider: 'claude-code',
    }),
  );
  const askMcpConfigPath = path.join(os.tmpdir(), `lobe-cc-mcp-${placeholderOperationId}.json`);
  await writeFile(
    askMcpConfigPath,
    JSON.stringify({
      mcpServers: {
        lobe_cc: {
          alwaysLoad: true,
          type: 'http',
          url: askServer.urlForOperation(placeholderOperationId),
        },
      },
    }),
    'utf8',
  );
  const runContext = await createPrewarmRunContext();

  const permissionMode = isHeteroPermissionMode(options.prewarmPermissionMode)
    ? options.prewarmPermissionMode
    : undefined;
  const { resolvedCommand, spawnOptions } = await buildHeteroSpawnOptions({
    askBridge,
    askMcpConfigPath,
    conversation: true,
    identityEnv: runContext.env,
    modes: { permissionMode, systemPrompt: init.systemPrompt },
    operationId: placeholderOperationId,
    options,
    uploadImage: createLambdaImageUploader(),
  });
  keepHostLhFirst(spawnOptions.env);

  let rawChunks: Buffer[] | undefined = [];
  let rawBytes = 0;
  let rawTee: ((chunk: Buffer) => void) | undefined;
  let deliverPrompt!: (prompt: AgentPromptInput) => void;
  const deferredPrompt = new Promise<AgentPromptInput>((resolve) => {
    deliverPrompt = resolve;
  });
  const startupAbort = new AbortController();
  let claimed = false;
  // Once set, a claim is never acknowledged: the process is about to exit.
  let shuttingDown = false;

  const handlePromise = spawnAgent({
    ...spawnOptions,
    deferredPrompt,
    onRawStdout: (chunk) => {
      if (rawTee) return rawTee(chunk);
      if (!rawChunks || rawBytes + chunk.length > RAW_BUFFER_CAP) return;
      rawChunks.push(chunk);
      rawBytes += chunk.length;
    },
    prompt: '',
    resumeSessionId: options.resume,
    signal: startupAbort.signal,
  });

  const shutdown = async (reason: string): Promise<void> => {
    if (claimed || shuttingDown) return;
    shuttingDown = true;
    log.info(`Prewarmed agent not claimed (${reason}), exiting`);
    startupAbort.abort(new Error(`Prewarm ended: ${reason}`));
    await handlePromise.then(
      (handle) => handle.kill('SIGTERM'),
      () => {},
    );
    await askServer.stop().catch(() => {});
    await unlink(askMcpConfigPath).catch(() => {});
    await runContext.cleanup();
    process.exit(0);
  };

  const claim = await new Promise<Extract<HeteroPrewarmStdinMessage, { type: 'claim' }>>(
    (resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const armTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(() => void shutdown('wait ran out'), ttlMs);
      };
      armTimer();
      // Keepalives restart the wait, never past this.
      const lifetime = setTimeout(
        () => void shutdown('lifetime ran out'),
        HETERO_PREWARM_MAX_LIFETIME_MS,
      );
      // spawnAgent settles before the prompt only when Claude Code is gone.
      void handlePromise.then(
        () => void shutdown('agent exited'),
        () => void shutdown('agent failed to start'),
      );
      void (async () => {
        for await (const line of { [Symbol.asyncIterator]: () => stdinLines }) {
          // A claim after shutdown began goes unacknowledged, so the
          // dispatcher starts the run cold instead of losing it to the exit.
          if (shuttingDown) continue;
          const message = parseStdinMessage(line);
          if (message?.type === 'keepalive') armTimer();
          if (message?.type !== 'claim') continue;
          claimed = true;
          clearTimeout(timer);
          clearTimeout(lifetime);
          return resolve(message);
        }
        void shutdown('stdin ended');
      })();
    },
  );

  const { identity } = claim;
  // As a cold spawn's env: every reader in this process (ingest, heartbeat,
  // token renewal) and the files the agent's `lh` commands read.
  process.env.LOBEHUB_JWT = identity.jwt;
  Object.assign(process.env, runContextEnvFromIdentity(identity));
  await runContext.bind(identity);
  // The dispatcher acknowledges the run only after this line.
  process.stdout.write(`${HETERO_PREWARM_CLAIM_READY_LINE}\n`);

  return {
    askBridge,
    askMcpConfigPath,
    askOperationId: placeholderOperationId,
    askServer,
    bridgeEvents: () => restamp(askBridge.events(), placeholderOperationId, identity.operationId),
    identity,
    input: claim.input,
    resolvedCommand,
    start: async (prompt, { onRawStdout, signal }) => {
      for (const chunk of rawChunks ?? []) onRawStdout?.(chunk);
      rawChunks = undefined;
      rawTee = onRawStdout;
      const abort = () => startupAbort.abort(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
      deliverPrompt(prompt);
      const handle = await handlePromise;
      handle.events = restamp(handle.events, placeholderOperationId, identity.operationId);
      return handle;
    },
  };
};
