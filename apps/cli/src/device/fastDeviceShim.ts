import fs from 'node:fs';
import path from 'node:path';

import { CLI_PRIMARY_BIN, resolveCliDirName } from '../constants/identity';
import {
  DEFAULT_AGENT_REMOTE_EXEC_TIMEOUT_SEC,
  DEFAULT_TIMEOUT_HARD_CLOSE_MS,
  DEFAULT_TIMEOUT_TERM_GRACE_MS,
  REMOTE_EXEC_TIMEOUT_EXIT_CODE,
} from './execTimeout';
import { getPoolHomeDir, RBEP_POOL_PROTOCOL_VERSION } from './rbepPool/protocol';

const FAST_BIN_DIR_NAME = 'fast-bin';

export interface FastDeviceShimInfo {
  binDir: string;
  shimPath: string;
}

/**
 * The fast-path `lh device` shim is enabled on POSIX by default and can be
 * disabled with `LOBEHUB_DEVICE_FAST_SHIM=0|false|off`.
 */
export const isFastDeviceShimEnabled = (
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean => {
  if (platform === 'win32') return false;
  const raw = env.LOBEHUB_DEVICE_FAST_SHIM?.trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
};

/**
 * Builds a tiny (~10 KB), zero-dependency ESM Node wrapper for `lh`.
 *
 * When invoked as `lh device read|edit|write|cp|exec` with an already-warm
 * local `rbepPool` host and cached gateway/token, it talks directly over the
 * pool's local Unix socket using only Node built-ins (~35 ms cold start instead
 * of parsing the ~18 MB full CLI bundle). Any cache miss, unknown flag,
 * interactive TTY, `go-v1` gateway, or other command delegates transparently
 * to the real CLI bundle.
 */
export function buildFastDeviceShimSource(params: {
  cliDirName: string;
  cliEntry: string;
  execPath: string;
}): string {
  const execPathLit = JSON.stringify(params.execPath);
  const cliEntryLit = JSON.stringify(params.cliEntry);
  const cliDirNameLit = JSON.stringify(params.cliDirName);
  const protoVersionLit = String(RBEP_POOL_PROTOCOL_VERSION);
  const timeoutExitCodeLit = String(REMOTE_EXEC_TIMEOUT_EXIT_CODE);
  const defaultAgentTimeoutSecLit = String(DEFAULT_AGENT_REMOTE_EXEC_TIMEOUT_SEC);
  const timeoutTermGraceMsLit = String(DEFAULT_TIMEOUT_TERM_GRACE_MS);
  const timeoutHardCloseMsLit = String(DEFAULT_TIMEOUT_HARD_CLOSE_MS);

  return `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const FALLBACK_EXEC_PATH = ${execPathLit};
const FALLBACK_CLI_ENTRY = ${cliEntryLit};
const DEFAULT_CLI_DIR_NAME = ${cliDirNameLit};
const PROTOCOL_VERSION = ${protoVersionLit};
const TIMEOUT_EXIT_CODE = ${timeoutExitCodeLit};
const DEFAULT_AGENT_TIMEOUT_SEC = ${defaultAgentTimeoutSecLit};
const TIMEOUT_TERM_GRACE_MS = ${timeoutTermGraceMsLit};
const TIMEOUT_HARD_CLOSE_MS = ${timeoutHardCloseMsLit};
const OFFICIAL_SERVER_URL = 'https://api.lobehub.com';
const LEGACY_SERVER_URL = 'https://app.lobehub.com';
const SHELL_OP_RE = /[|&;<>\\x60\\n]|\\$\\(/;
const EXPLICIT_PATH_RE = /^(?:\\/|\\.\\.?\\/|~\\/|[A-Za-z]:\\\\)/;
const WORKSPACE_ID_RE = /^ws_[\\w-]+$/;

function fallback(stdinPayload) {
  const child = spawn(FALLBACK_EXEC_PATH, [FALLBACK_CLI_ENTRY, ...process.argv.slice(2)], {
    stdio: stdinPayload !== undefined ? ['pipe', 'inherit', 'inherit'] : 'inherit',
  });
  if (stdinPayload !== undefined && child.stdin) {
    child.stdin.on('error', () => {});
    child.stdin.end(stdinPayload);
  }
  child.on('exit', (code, signal) => {
    if (signal) {
      try { process.kill(process.pid, signal); } catch {}
      process.exit(1);
    }
    process.exit(code ?? 1);
  });
  child.on('error', () => process.exit(1));
}

function isPoolEnabled() {
  const raw = process.env.LOBEHUB_DEVICE_POOL?.trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}

function isAgentFilesEnabled() {
  const raw = process.env.LOBEHUB_DEVICE_AGENT_FILES?.trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}

function parseTimeoutMs(raw) {
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds === 0) return 0;
  return Math.max(1, Math.round(seconds * 1000));
}

function resolveEffectiveTimeoutMs(explicitTimeoutMs) {
  if (explicitTimeoutMs !== undefined) {
    return explicitTimeoutMs > 0 ? explicitTimeoutMs : undefined;
  }
  const envRaw = process.env.LOBEHUB_DEVICE_EXEC_TIMEOUT_SEC?.trim();
  if (envRaw !== undefined && envRaw !== '') {
    const parsed = parseTimeoutMs(envRaw);
    if (parsed !== null) {
      return parsed > 0 ? parsed : undefined;
    }
  }
  if (process.env.LOBEHUB_OPERATION_ID?.trim()) {
    return DEFAULT_AGENT_TIMEOUT_SEC * 1000;
  }
  return undefined;
}

function formatTimeoutMessage(timeoutMs) {
  const seconds = timeoutMs / 1000;
  const duration = Number.isInteger(seconds) ? seconds + 's' : Number(seconds.toFixed(2)) + 's';
  return (
    'lh device exec timed out after ' +
    duration +
    ' and terminated the remote command. Re-run with --timeout <seconds> (or --timeout 0 to disable) for longer commands, prefer rg or git grep instead of unfiltered grep -r on large directories, or use \\'lh device exec -- lh term new --name <name> -- <command>\\' for long-running processes.\\n'
  );
}

function cliHome() {
  const dirName = process.env.LOBEHUB_CLI_HOME?.trim() || DEFAULT_CLI_DIR_NAME;
  return path.join(os.homedir(), dirName);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeServerUrl(url) {
  if (!url) return undefined;
  const trimmed = url.replace(/\\/$/, '');
  return trimmed === LEGACY_SERVER_URL ? OFFICIAL_SERVER_URL : trimmed;
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return undefined;
  }
}

function resolveSessionKey() {
  const topicId = process.env.LOBEHUB_TOPIC_ID?.trim();
  if (!topicId) return 'default';
  return topicId.replace(/[^\\w-]/g, '_');
}

function readSessionDevice(home, key) {
  const parsed = readJsonFile(path.join(home, 'device-sessions', key + '.json'));
  if (!parsed || typeof parsed.deviceId !== 'string' || !parsed.deviceId) return undefined;
  return {
    cwd: typeof parsed.cwd === 'string' && parsed.cwd ? parsed.cwd : undefined,
    deviceId: parsed.deviceId,
    workspaceId:
      typeof parsed.workspaceId === 'string' && parsed.workspaceId
        ? parsed.workspaceId
        : undefined,
  };
}

function writeSessionDevice(home, key, deviceId, opts) {
  try {
    const dir = path.join(home, 'device-sessions');
    fs.mkdirSync(dir, { mode: 0o700, recursive: true });
    const existing = readSessionDevice(home, key);
    const same = existing?.deviceId === deviceId;
    const cwd =
      opts.cwd !== undefined ? opts.cwd.trim() || undefined : same ? existing?.cwd : undefined;
    const workspaceId =
      opts.workspaceId !== undefined
        ? opts.workspaceId.trim() || undefined
        : same
          ? existing?.workspaceId
          : undefined;
    const entry = {
      ...(cwd ? { cwd } : {}),
      deviceId,
      updatedAt: new Date().toISOString(),
      ...(workspaceId ? { workspaceId } : {}),
    };
    fs.writeFileSync(path.join(dir, key + '.json'), JSON.stringify(entry) + '\\n', {
      mode: 0o600,
    });
  } catch {}
}

function resolveAuth(home) {
  if (process.env.LOBEHUB_JWT !== '') {
    const jwtFile = process.env.LOBEHUB_JWT_FILE?.trim();
    if (jwtFile) {
      try {
        const fromFile = fs.readFileSync(jwtFile, 'utf8').trim();
        if (fromFile) process.env.LOBEHUB_JWT = fromFile;
      } catch {}
    }
  }
  const settings = readJsonFile(path.join(home, 'settings.json'));
  const serverUrl =
    normalizeServerUrl(process.env.LOBEHUB_SERVER) ||
    normalizeServerUrl(settings?.serverUrl) ||
    OFFICIAL_SERVER_URL;

  const envJwt = process.env.LOBEHUB_JWT;
  if (envJwt) return { serverUrl, token: envJwt };

  if (process.env.LOBEHUB_CLI_API_KEY) return undefined;
  if (process.env.LOBEHUB_TOPIC_ID || process.env.LOBEHUB_OPERATION_ID) return undefined;

  const creds = readJsonFile(path.join(home, 'credentials.json'));
  if (!creds || typeof creds.accessToken !== 'string' || !creds.accessToken) return undefined;
  if (typeof creds.expiresAt === 'number' && creds.expiresAt - Date.now() < 60_000) {
    return undefined;
  }
  return { serverUrl, token: creds.accessToken };
}

function resolveWorkspaceScope(home, explicitWorkspace) {
  if (explicitWorkspace !== undefined) {
    const trimmed = explicitWorkspace.trim();
    if (!trimmed || trimmed === 'personal') return { ok: true, workspaceId: undefined };
    if (!WORKSPACE_ID_RE.test(trimmed)) return { ok: false };
    return { ok: true, workspaceId: trimmed };
  }
  const envWs = process.env.LOBEHUB_WORKSPACE_ID?.trim();
  if (envWs) {
    if (envWs === 'personal') return { ok: true, workspaceId: undefined };
    return { ok: true, workspaceId: envWs };
  }
  if (fs.existsSync(path.join(home, 'active-workspace'))) return { ok: false };
  return { ok: true, workspaceId: undefined };
}

function decodeCachedGateway(raw) {
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.url === 'string' && parsed.url) {
        return { engine: parsed.engine === 'go-v1' ? 'go-v1' : undefined, url: parsed.url };
      }
    } catch {}
  }
  return { url: raw };
}

function normalizeRemoteExecArgv(argv) {
  if (argv.length !== 1) return argv;
  const raw = argv[0];
  const trimmed = raw.trim();
  if (!trimmed) return argv;
  if (SHELL_OP_RE.test(trimmed)) return ['sh', '-c', raw];
  if (/\\s/.test(trimmed) && !EXPLICIT_PATH_RE.test(trimmed)) return ['sh', '-c', raw];
  return argv;
}

function openPoolSocket(state, request) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(state.endpoint);
    socket.setEncoding('utf8');
    let buffer = '';
    let settled = false;
    const onData = (chunk) => {
      buffer += chunk;
      const nl = buffer.indexOf('\\n');
      if (nl === -1) return;
      settled = true;
      socket.off('data', onData);
      try {
        resolve({ response: JSON.parse(buffer.slice(0, nl)), rest: buffer.slice(nl + 1), socket });
      } catch (err) {
        socket.destroy();
        reject(err);
      }
    };
    socket.on('data', onData);
    socket.once('connect', () => {
      socket.write(
        JSON.stringify({ ...request, token: state.token, version: PROTOCOL_VERSION }) + '\\n',
      );
    });
    socket.once('error', (err) => {
      if (!settled) { settled = true; reject(err); }
    });
    socket.once('close', () => {
      if (!settled) { settled = true; reject(new Error('closed')); }
    });
  });
}

async function requestPoolUnary(state, request) {
  const { response, socket } = await openPoolSocket(state, request);
  socket.destroy();
  return response;
}

function readStdinUtf8() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(typeof c === 'string' ? Buffer.from(c) : c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

function writeStream(stream, buf) {
  if (stream.write(buf)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      stream.off('drain', done);
      stream.off('close', done);
      stream.off('error', done);
      resolve();
    };
    stream.once('drain', done);
    stream.once('close', done);
    stream.once('error', done);
  });
}

function parseFsFlags(sub, args) {
  const opts = {};
  const positionals = [];
  let afterDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!afterDash && arg === '--') {
      afterDash = true;
      continue;
    }
    if (afterDash || !arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    if (arg === '-h' || arg === '--help' || arg === '-V' || arg === '--version') return null;
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const nextVal = () => {
      if (eq !== -1) return arg.slice(eq + 1);
      if (i + 1 >= args.length) return undefined;
      i += 1;
      return args[i];
    };
    switch (flag) {
      case '-d':
      case '--device': {
        const v = nextVal(); if (v === undefined) return null; opts.device = v; break;
      }
      case '--cwd': {
        const v = nextVal(); if (v === undefined) return null; opts.cwd = v; break;
      }
      case '--gateway': {
        const v = nextVal(); if (v === undefined) return null; opts.gateway = v; break;
      }
      case '--workspace': {
        const v = nextVal(); if (v === undefined) return null; opts.workspace = v; break;
      }
      case '--json': opts.json = true; break;
      default: {
        if (sub === 'read') {
          if (flag === '--offset') {
            const v = nextVal(); if (v === undefined) return null; opts.offset = Number.parseInt(v, 10); break;
          }
          if (flag === '--limit') {
            const v = nextVal(); if (v === undefined) return null; opts.limit = Number.parseInt(v, 10); break;
          }
          if (flag === '--image-dir') {
            const v = nextVal(); if (v === undefined) return null; opts.imageDir = v; break;
          }
          if (flag === '--raw') { opts.raw = true; break; }
        } else if (sub === 'edit') {
          if (flag === '--old') { const v = nextVal(); if (v === undefined) return null; opts.old = v; break; }
          if (flag === '--new') { const v = nextVal(); if (v === undefined) return null; opts.new = v; break; }
          if (flag === '--old-file') { const v = nextVal(); if (v === undefined) return null; opts.oldFile = v; break; }
          if (flag === '--new-file') { const v = nextVal(); if (v === undefined) return null; opts.newFile = v; break; }
          if (flag === '--all') { opts.all = true; break; }
          if (flag === '--dry-run') { opts.dryRun = true; break; }
        } else if (sub === 'write') {
          if (flag === '--content') { const v = nextVal(); if (v === undefined) return null; opts.content = v; break; }
          if (flag === '--from') { const v = nextVal(); if (v === undefined) return null; opts.from = v; break; }
          if (flag === '--append') { opts.append = true; break; }
          if (flag === '--no-mkdir') { opts.mkdir = false; break; }
        }
        return null;
      }
    }
  }
  return { opts, positionals };
}

function parseExecFlags(args) {
  const opts = { agentFiles: undefined, env: [] };
  let deviceId;
  const cmdArgv = [];
  let inCmd = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (inCmd) {
      cmdArgv.push(arg);
      continue;
    }
    if (arg === '--') {
      inCmd = true;
      continue;
    }
    if (!arg.startsWith('-')) {
      if (deviceId === undefined) {
        deviceId = arg;
      } else {
        inCmd = true;
        cmdArgv.push(arg);
      }
      continue;
    }
    if (arg === '-h' || arg === '--help' || arg === '-V' || arg === '--version') return null;
    if (arg === '-t' || arg === '--tty') return null;
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const nextVal = () => {
      if (eq !== -1) return arg.slice(eq + 1);
      if (i + 1 >= args.length) return undefined;
      i += 1;
      return args[i];
    };
    switch (flag) {
      case '--cwd': { const v = nextVal(); if (v === undefined) return null; opts.cwd = v; break; }
      case '-e':
      case '--env': { const v = nextVal(); if (v === undefined) return null; opts.env.push(v); break; }
      case '--no-tty': opts.tty = false; break;
      case '--no-agent-files': opts.agentFiles = false; break;
      case '--timeout': { const v = nextVal(); if (v === undefined) return null; opts.timeout = v; break; }
      case '--gateway': { const v = nextVal(); if (v === undefined) return null; opts.gateway = v; break; }
      case '--workspace': { const v = nextVal(); if (v === undefined) return null; opts.workspace = v; break; }
      default: return null;
    }
  }
  if (cmdArgv.length === 0) return null;
  return { cmdArgv, deviceId, opts };
}

async function resolveCachedTarget(state, auth, deviceId, workspaceId, gatewayOverride) {
  const gwKey = gatewayOverride ? undefined : 'gw:' + sha256(auth.serverUrl);
  const tokKey = workspaceId
    ? 'tok:' + sha256(auth.serverUrl + '\\0' + sha256(auth.token) + '\\0' + workspaceId + '\\0' + deviceId)
    : undefined;
  const keys = [gwKey, tokKey].filter(Boolean);
  let hits = {};
  if (keys.length > 0) {
    const res = await requestPoolUnary(state, { keys, op: 'cache_get' });
    if (!res?.ok) return null;
    hits = res.result || {};
  }
  let gatewayUrl = gatewayOverride;
  if (!gatewayUrl) {
    const rawGw = gwKey ? hits[gwKey] : undefined;
    if (!rawGw) return null;
    const decoded = decodeCachedGateway(rawGw);
    if (decoded.engine === 'go-v1') return null;
    gatewayUrl = decoded.url;
  }
  const token = tokKey ? hits[tokKey] : auth.token;
  if (!token) return null;
  return { deviceId, gatewayUrl, token, ...(workspaceId ? { workspaceId } : {}) };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] !== 'device' || !isPoolEnabled()) return fallback();
  const sub = argv[1];
  if (sub !== 'read' && sub !== 'edit' && sub !== 'write' && sub !== 'cp' && sub !== 'exec') {
    return fallback();
  }

  const home = cliHome();
  const poolState = readJsonFile(path.join(home, 'rbep-pool.json'));
  if (!poolState || typeof poolState.endpoint !== 'string' || typeof poolState.token !== 'string') {
    return fallback();
  }

  const auth = resolveAuth(home);
  if (!auth) return fallback();

  const sessionKey = resolveSessionKey();
  const session = readSessionDevice(home, sessionKey);

  if (sub === 'exec') {
    const useTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const parsed = parseExecFlags(argv.slice(2));
    if (!parsed) return fallback();
    if (parsed.opts.tty !== false && useTty) return fallback();

    let explicitTimeoutMs;
    if (parsed.opts.timeout !== undefined) {
      const parsedMs = parseTimeoutMs(parsed.opts.timeout);
      if (parsedMs === null) return fallback();
      explicitTimeoutMs = parsedMs;
    }
    const effectiveTimeoutMs = resolveEffectiveTimeoutMs(explicitTimeoutMs);

    const envMap = {};
    for (const entry of parsed.opts.env) {
      const eq = entry.indexOf('=');
      if (eq <= 0) return fallback();
      envMap[entry.slice(0, eq)] = entry.slice(eq + 1);
    }

    const explicitDevice = parsed.deviceId?.trim();
    const deviceId = explicitDevice || session?.deviceId;
    if (!deviceId) return fallback();
    // The full CLI asks the server for the ticket of the run's saved credentials.
    if (process.env.LOBEHUB_HAND_CREDENTIAL_DEVICE === deviceId) return fallback();

    const sameAsSession = session?.deviceId === deviceId;
    const cwd = parsed.opts.cwd ?? (sameAsSession ? session?.cwd : undefined);
    const wsScope = resolveWorkspaceScope(
      home,
      parsed.opts.workspace ?? (sameAsSession ? session?.workspaceId : undefined),
    );
    if (!wsScope.ok) return fallback();

    let target;
    try {
      target = await resolveCachedTarget(
        poolState,
        auth,
        deviceId,
        wsScope.workspaceId,
        parsed.opts.gateway,
      );
    } catch {
      return fallback();
    }
    if (!target) return fallback();

    const effectiveArgv = normalizeRemoteExecArgv(parsed.cmdArgv);
    const wantAgentFiles =
      parsed.opts.agentFiles !== false && !process.stderr.isTTY && isAgentFilesEnabled();
    const hostSupportsRenderedAgentFiles =
      Array.isArray(poolState.capabilities) &&
      poolState.capabilities.includes('rendered-agent-files');
    // Older pool hosts emit raw agent_files.data without rendered; delegate to
    // the full CLI so device_agent_files instructions/skills are never dropped.
    if (wantAgentFiles && !hostSupportsRenderedAgentFiles) return fallback();
    const req = {
      ...(wantAgentFiles ? { agentFilesSessionKey: sessionKey } : {}),
      argv: effectiveArgv,
      ...(cwd ? { cwd } : {}),
      ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
      op: 'exec',
      target,
      wantAgentFiles,
    };

    let opened;
    try {
      opened = await openPoolSocket(poolState, req);
    } catch {
      return fallback();
    }
    if (!opened.response?.ok) {
      opened.socket.destroy();
      const code = opened.response?.code;
      if (code === 'host_unavailable' || code === 'stopping') return fallback();
      process.stderr.write((opened.response?.error || 'Remote exec failed') + '\\n');
      process.exit(1);
    }

    if (explicitDevice) {
      writeSessionDevice(home, sessionKey, deviceId, {
        ...(parsed.opts.cwd !== undefined ? { cwd: parsed.opts.cwd } : {}),
        ...(parsed.opts.workspace !== undefined ? { workspaceId: wsScope.workspaceId ?? '' } : {}),
      });
    }

    const { socket } = opened;
    let buffer = opened.rest;
    let exitCode = 1;
    let settled = false;
    let timedOut = false;
    let mainTimer;
    let graceTimer;
    let hardCloseTimer;
    let writeChain = Promise.resolve();

    const clearTimers = () => {
      if (mainTimer) clearTimeout(mainTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (hardCloseTimer) clearTimeout(hardCloseTimer);
      mainTimer = undefined;
      graceTimer = undefined;
      hardCloseTimer = undefined;
    };

    const sendFrame = (frame) => {
      if (!socket.destroyed && socket.writable) socket.write(JSON.stringify(frame) + '\\n');
    };
    const onStdin = (chunk) => sendFrame({ data: chunk.toString('base64'), kind: 'stdin' });
    const onStdinEnd = () => sendFrame({ kind: 'stdin_eof' });
    const onSigInt = () => sendFrame({ kind: 'signal', signal: 'INT' });
    const onSigTerm = () => sendFrame({ kind: 'signal', signal: 'TERM' });

    process.on('SIGINT', onSigInt);
    process.on('SIGTERM', onSigTerm);
    process.stdin.resume();
    process.stdin.on('data', onStdin);
    process.stdin.on('end', onStdinEnd);

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimers();
      process.stdin.off('data', onStdin);
      process.stdin.off('end', onStdinEnd);
      process.off('SIGINT', onSigInt);
      process.off('SIGTERM', onSigTerm);
      process.stdin.pause();
      socket.destroy();
      const finalCode = timedOut ? TIMEOUT_EXIT_CODE : code;
      writeChain.finally(() => process.exit(finalCode));
    };

    if (effectiveTimeoutMs) {
      mainTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        writeChain = writeChain.then(() =>
          writeStream(process.stderr, Buffer.from(formatTimeoutMessage(effectiveTimeoutMs), 'utf8')),
        );
        sendFrame({ kind: 'signal', signal: 'TERM' });
        graceTimer = setTimeout(() => {
          if (settled) return;
          sendFrame({ kind: 'signal', signal: 'KILL' });
          hardCloseTimer = setTimeout(() => {
            if (settled) return;
            finish(TIMEOUT_EXIT_CODE);
          }, TIMEOUT_HARD_CLOSE_MS);
          hardCloseTimer.unref?.();
        }, TIMEOUT_TERM_GRACE_MS);
        graceTimer.unref?.();
      }, effectiveTimeoutMs);
      mainTimer.unref?.();
    }

    const handleLine = (line) => {
      if (!line) return;
      let frame;
      try { frame = JSON.parse(line); } catch { return; }
      if (frame.kind === 'stdout') {
        writeChain = writeChain.then(() => writeStream(process.stdout, Buffer.from(frame.data, 'base64')));
      } else if (frame.kind === 'stderr') {
        writeChain = writeChain.then(() => writeStream(process.stderr, Buffer.from(frame.data, 'base64')));
      } else if (frame.kind === 'agent_files' && frame.rendered) {
        writeChain = writeChain.then(() => writeStream(process.stderr, Buffer.from(frame.rendered, 'utf8')));
      } else if (frame.kind === 'exited') {
        exitCode = frame.code;
        if (frame.closeMessage) {
          writeChain = writeChain.then(() =>
            writeStream(process.stderr, Buffer.from('remote exec closed: ' + frame.closeMessage + '\\n', 'utf8')),
          );
        }
        finish(exitCode);
      }
    };

    const drain = () => {
      let nl = buffer.indexOf('\\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        handleLine(line);
        nl = buffer.indexOf('\\n');
      }
    };
    socket.on('data', (chunk) => { buffer += chunk; drain(); });
    socket.once('close', () => finish(exitCode));
    socket.once('error', () => finish(exitCode));
    drain();
    return;
  }

  // fs subcommands: read | edit | write | cp
  const parsed = parseFsFlags(sub, argv.slice(2));
  if (!parsed) return fallback();
  const { opts, positionals } = parsed;

  if (sub === 'read' && positionals.length === 0) return fallback();
  if ((sub === 'edit' || sub === 'write') && positionals.length !== 1) return fallback();
  if (sub === 'cp' && positionals.length !== 2) return fallback();

  const explicitDevice = opts.device?.trim();
  const deviceId = explicitDevice || session?.deviceId;
  if (!deviceId) return fallback();

  const sameAsSession = session?.deviceId === deviceId;
  const cwd = opts.cwd ?? (sameAsSession ? session?.cwd : undefined);
  const wsScope = resolveWorkspaceScope(
    home,
    opts.workspace ?? (sameAsSession ? session?.workspaceId : undefined),
  );
  if (!wsScope.ok) return fallback();

  let target;
  try {
    target = await resolveCachedTarget(poolState, auth, deviceId, wsScope.workspaceId, opts.gateway);
  } catch {
    return fallback();
  }
  if (!target) return fallback();

  let req;
  let consumedStdin;
  if (sub === 'read') {
    const imageDir = opts.imageDir ? path.resolve(opts.imageDir) : undefined;
    req = {
      ...(cwd ? { cwd } : {}),
      ...(imageDir ? { imageDir } : {}),
      ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
      ...(opts.offset !== undefined ? { offset: opts.offset } : {}),
      op: 'fs_read',
      paths: positionals,
      ...(opts.raw ? { raw: true } : {}),
      target,
    };
  } else if (sub === 'edit') {
    let oldString;
    let newString;
    try {
      oldString = opts.oldFile !== undefined ? fs.readFileSync(opts.oldFile, 'utf8') : opts.old;
      newString = opts.newFile !== undefined ? fs.readFileSync(opts.newFile, 'utf8') : opts.new;
    } catch (err) {
      process.stderr.write((err?.message || 'Failed to read edit input file') + '\\n');
      process.exit(1);
    }
    let replaceAll = Boolean(opts.all);
    if (oldString === undefined && newString === undefined && !process.stdin.isTTY) {
      const raw = await readStdinUtf8();
      consumedStdin = Buffer.from(raw, 'utf8');
      let payload;
      try { payload = JSON.parse(raw); } catch (err) {
        process.stderr.write('Invalid JSON on stdin: ' + err.message + '\\n');
        process.exit(2);
      }
      if (typeof payload?.old !== 'string' || typeof payload?.new !== 'string') {
        process.stderr.write('Stdin JSON must be \`{ "old": "...", "new": "...", "replaceAll"?: boolean }\`.\\n');
        process.exit(2);
      }
      oldString = payload.old;
      newString = payload.new;
      if (payload.replaceAll === true) replaceAll = true;
    }
    if (oldString === undefined || newString === undefined) return fallback(consumedStdin);
    req = {
      ...(cwd ? { cwd } : {}),
      ...(opts.dryRun ? { dryRun: true } : {}),
      newString,
      oldString,
      op: 'fs_edit',
      path: positionals[0],
      ...(replaceAll ? { replaceAll: true } : {}),
      target,
    };
  } else if (sub === 'write') {
    const hostSupportsFastFs =
      Array.isArray(poolState.capabilities) && poolState.capabilities.includes('fast-fs-v1');
    let contentFilePath;
    let bytes;
    if (opts.from !== undefined) {
      const resolvedFrom = path.resolve(opts.from);
      try {
        const stat = fs.statSync(resolvedFrom);
        if (hostSupportsFastFs && stat.size > 256 * 1024) {
          contentFilePath = resolvedFrom;
        } else {
          bytes = fs.readFileSync(resolvedFrom);
        }
      } catch (err) {
        process.stderr.write((err?.message || 'Failed to read --from file') + '\\n');
        process.exit(1);
      }
    } else if (opts.content !== undefined) bytes = Buffer.from(opts.content, 'utf8');
    else if (!process.stdin.isTTY) {
      bytes = Buffer.from(await readStdinUtf8(), 'utf8');
      consumedStdin = bytes;
    } else return fallback();
    req = {
      ...(opts.append ? { append: true } : {}),
      ...(contentFilePath
        ? { contentFilePath }
        : { contentBase64: bytes.toString('base64') }),
      ...(cwd ? { cwd } : {}),
      ...(opts.mkdir !== undefined ? { mkdir: opts.mkdir } : {}),
      op: 'fs_write',
      path: positionals[0],
      target,
    };
  } else {
    const src = positionals[0].startsWith('remote:') ? positionals[0] : path.resolve(positionals[0]);
    const dst = positionals[1].startsWith('remote:') ? positionals[1] : path.resolve(positionals[1]);
    req = { ...(cwd ? { cwd } : {}), dst, op: 'fs_cp', src, target };
  }

  let res;
  try {
    res = await requestPoolUnary(poolState, req);
  } catch {
    return fallback(consumedStdin);
  }
  if (!res?.ok) {
    if (
      res?.code === 'host_unavailable' ||
      res?.code === 'stopping' ||
      res?.code === 'unsupported_version'
    ) {
      return fallback(consumedStdin);
    }
    process.stderr.write((res?.error || 'Remote operation failed') + '\\n');
    process.exit(1);
  }

  if (explicitDevice) {
    writeSessionDevice(home, sessionKey, deviceId, {
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts.workspace !== undefined ? { workspaceId: wsScope.workspaceId ?? '' } : {}),
    });
  }

  const result = res.result;
  if (sub === 'read') {
    if (opts.json) {
      process.stdout.write(JSON.stringify(result.length === 1 ? result[0] : result, null, 2) + '\\n');
      if (result.some((r) => r.kind === 'error')) process.exit(1);
      return;
    }
    let failed = false;
    const multiple = result.length > 1;
    for (const item of result) {
      if (multiple) process.stdout.write('==> ' + item.path + ' <==\\n');
      if (item.kind === 'error') {
        failed = true;
        process.stderr.write(item.path + ': ' + item.error + '\\n');
        continue;
      }
      if (item.kind === 'binary') {
        process.stderr.write(item.path + ': ' + item.error + '\\n');
        continue;
      }
      if (item.kind === 'image') {
        process.stdout.write('Image fetched from remote device (' + item.bytes + ' bytes): ' + item.localImagePath + '\\n');
        continue;
      }
      if (item.kind === 'document') {
        process.stdout.write('Document fetched from remote device (' + item.bytes + ' bytes): ' + item.localFilePath + '\\n');
        continue;
      }
      if (item.kind === 'directory') {
        if (item.content) process.stdout.write(item.content);
        if (item.truncated) {
          process.stdout.write(
            '... showing ' + (item.entries ? item.entries.length : 0) + ' of ' + (item.totalEntries ?? 0) + ' entries\\n',
          );
        }
        continue;
      }
      if (item.content) process.stdout.write(item.content);
      if (item.truncated) {
        process.stdout.write(
          '... showing lines ' + item.startLine + '-' + item.endLine + ' of ' + item.totalLines +
          ' (pass --offset ' + ((item.endLine ?? 0) + 1) + ' for more)\\n',
        );
      }
    }
    if (failed) process.exit(1);
    return;
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\\n');
    return;
  }
  if (sub === 'edit') {
    if (result.diff) process.stdout.write(result.diff);
    return;
  }
  if (sub === 'write') {
    const verb = result.appended ? 'Appended' : result.created ? 'Created' : 'Wrote';
    process.stdout.write('✓ ' + verb + ' ' + result.path + ' (' + result.bytes + ' bytes)\\n');
    return;
  }
  if (sub === 'cp') {
    process.stdout.write('✓ Copied ' + result.src + ' -> ' + result.dst + ' (' + result.bytes + ' bytes)\\n');
  }
}

void main();
`;
}

const isNodeExecutable = (execPath: string): boolean =>
  /^node(?:\d+(?:\.\d+)*)?$/i.test(path.basename(execPath));

/**
 * Ensures `<home>/fast-bin/lh` exists and matches the current CLI entry.
 * Returns `undefined` when disabled or unsupported (e.g. Windows or Electron host).
 */
export function ensureFastDeviceShim(params: {
  cliEntry?: string;
  execPath?: string;
  home?: string;
  platform?: NodeJS.Platform;
}): FastDeviceShimInfo | undefined {
  const platform = params.platform ?? process.platform;
  if (!isFastDeviceShimEnabled(process.env, platform)) return undefined;
  if (!params.cliEntry) return undefined;
  const execPath = params.execPath ?? process.execPath;
  if (!isNodeExecutable(execPath)) return undefined;

  const home = params.home ?? getPoolHomeDir();
  const binDir = path.join(home, FAST_BIN_DIR_NAME);
  const shimPath = path.join(binDir, CLI_PRIMARY_BIN);
  const source = buildFastDeviceShimSource({
    cliDirName: resolveCliDirName(),
    cliEntry: path.resolve(params.cliEntry),
    execPath,
  });

  try {
    fs.mkdirSync(binDir, { mode: 0o700, recursive: true });
    let existing: string | undefined;
    try {
      existing = fs.readFileSync(shimPath, 'utf8');
    } catch {
      // Not written yet.
    }
    if (existing !== source) {
      const tmpPath = `${shimPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, source, { mode: 0o755 });
      fs.renameSync(tmpPath, shimPath);
    }
    return { binDir, shimPath };
  } catch {
    return undefined;
  }
}
