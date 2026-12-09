import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { DiscoverAgentFilesParams, DiscoverAgentFilesResult } from '@lobechat/device-control';
import { extractCommandFileTargets } from '@lobechat/tool-runtime';

import { resolveCliDirName } from '../constants/identity';
import { pruneStale } from './sessionDevice';

/**
 * Agent files for `lh device exec`: the `AGENTS.md` / `CLAUDE.md` and skills of
 * the directories a remote command works in come back with its output, so an
 * agent driving a device through `exec` follows that tree's rules without
 * having to ask for them.
 *
 *   local `lh device exec`                    device `lh connect` / `exec-serve`
 *   Hello { capabilities: [.., CAPABILITY] } →  grants it (older devices do not)
 *   text { agent_files_request, argv, cwd }  →  parses the command, scans its dirs
 *   (RBEP exec runs alongside, unchanged)     ←  text { agent_files_response }
 *   stderr: rendered files not shown yet in this conversation
 *
 * RBEP only uses binary WebSocket frames and the gateway relay forwards text
 * frames untouched, so the request rides beside the exec session as text.
 * Nothing is sent unless the device granted the capability: an older device
 * would feed a text frame to its RBEP decoder and break the session.
 */
export const AGENT_FILES_CAPABILITY = 'lobehub.agent-files';

export interface AgentFilesRequest {
  argv: string[];
  cwd?: string;
  type: 'agent_files_request';
}

export interface AgentFilesInstruction {
  content: string;
  path: string;
  source: string;
}

export interface AgentFilesSkill {
  description: string;
  name: string;
  /** Absolute path of the SKILL.md on the device. */
  path: string;
}

export interface AgentFilesResponse {
  instructions: AgentFilesInstruction[];
  skills: AgentFilesSkill[];
  type: 'agent_files_response';
}

type Discover = (params: DiscoverAgentFilesParams) => Promise<DiscoverAgentFilesResult>;

const SHELLS = new Set(['bash', 'dash', 'ksh', 'sh', 'zsh']);
/** At most this many touched paths are scanned per command. */
const MAX_SCAN_TARGETS = 4;
/** Targets after the first stop once the scans used this much time. */
const SCAN_BUDGET_MS = 1500;

const quoteArg = (arg: string) =>
  /^[\w%+,./:=@-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;

/**
 * The shell text of an exec argv: the script of `sh -c '<script>'` (also
 * `bash -lc`), otherwise the argv joined back into one command line.
 */
export const commandScript = (argv: string[]): string => {
  const [program, ...args] = argv;
  if (!program) return '';
  if (SHELLS.has(path.basename(program))) {
    const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
    if (flag !== -1 && typeof args[flag + 1] === 'string') return args[flag + 1];
  }
  if (argv.length === 1) return program;
  return argv.map(quoteArg).join(' ');
};

export const parseAgentFilesRequest = (text: string): AgentFilesRequest | undefined => {
  try {
    const value = JSON.parse(text) as Partial<AgentFilesRequest>;
    if (value?.type !== 'agent_files_request' || !Array.isArray(value.argv)) return undefined;
    const argv = value.argv.filter((arg): arg is string => typeof arg === 'string');
    return { argv, cwd: typeof value.cwd === 'string' ? value.cwd : undefined, type: value.type };
  } catch {
    return undefined;
  }
};

export const parseAgentFilesResponse = (text: string): AgentFilesResponse | undefined => {
  try {
    const value = JSON.parse(text) as Partial<AgentFilesResponse>;
    if (value?.type !== 'agent_files_response') return undefined;
    if (!Array.isArray(value.instructions) || !Array.isArray(value.skills)) return undefined;
    return value as AgentFilesResponse;
  } catch {
    return undefined;
  }
};

let scanner: Promise<{ discoverAgentFiles: Discover }> | undefined;

/** Start loading the device-side scanner; later calls share the same load. */
export const preloadAgentFilesScanner = () => {
  scanner ??= import('@lobechat/device-control');
  return scanner.catch(() => {
    scanner = undefined;
  });
};

const defaultDiscover: Discover = async (params) => {
  scanner ??= import('@lobechat/device-control');
  return (await scanner).discoverAgentFiles(params);
};

/**
 * Device side: the agent files of the directories `request` works in — where
 * it runs (`--cwd`, else the device process's directory), then the paths its
 * command `cd`s into, reads or writes. Each walks
 * up to its repository root. Never throws: agent files are an addition, and a
 * failed scan answers with nothing found.
 */
export const answerAgentFilesRequest = async (
  request: AgentFilesRequest,
  discover: Discover = defaultDiscover,
): Promise<AgentFilesResponse> => {
  // Where the command runs: `--cwd` resolves against the device process's own
  // directory, as the spawned child's does, and without one the command runs there.
  const cwd = path.resolve(process.cwd(), request.cwd || '.');
  let commandTargets: string[] = [];
  try {
    commandTargets = extractCommandFileTargets(commandScript(request.argv)).map(
      (target) => target.path,
    );
  } catch {
    // An unparsable command still gets its cwd scanned.
  }
  const targets = [cwd, ...commandTargets].slice(0, MAX_SCAN_TARGETS);

  const instructions = new Map<string, AgentFilesInstruction>();
  const skills = new Map<string, AgentFilesSkill>();
  const knownDirs: string[] = [];
  const startedAt = Date.now();

  for (const [index, target] of targets.entries()) {
    if (index > 0 && Date.now() - startedAt >= SCAN_BUDGET_MS) break;
    try {
      const result = await discover({
        cwd,
        knownDirs: [...knownDirs],
        path: target,
      });
      knownDirs.push(...result.dirs);
      for (const item of result.instructions) instructions.set(item.path, item);
      for (const skill of result.skills) {
        const description = skill.description?.trim();
        // Same pool rule as a run: no description, or opted out of model use.
        if (!description || skill.disableModelInvocation) continue;
        if (!skills.has(skill.path))
          skills.set(skill.path, { description, name: skill.name, path: skill.path });
      }
    } catch {
      // Keep what the other targets found.
    }
  }

  return {
    instructions: [...instructions.values()],
    skills: [...skills.values()],
    type: 'agent_files_response',
  };
};

/**
 * Local side: whether to ask at all. Only when nobody watches stderr — an
 * agent's tool call captures it, a person at a terminal (even with stdout
 * redirected) would get pages of instructions they did not ask for.
 */
export const shouldRequestAgentFiles = (useTty: boolean) => !useTty && !process.stderr.isTTY;

/** How long a file shown once stays shown: later calls print a one-line reminder instead. */
const SHOWN_TTL_MS = 30 * 60 * 1000;
/** Instruction characters one exec prints, spent nearest file first. */
const MAX_INSTRUCTION_CHARS = 32_000;

/**
 * The conversation the caller runs in: a LobeHub agent run's topic, or a
 * Claude Code session. Without one every call prints everything.
 */
export const resolveAgentFilesSessionKey = (env: NodeJS.ProcessEnv = process.env) => {
  const key = env.LOBEHUB_TOPIC_ID?.trim() || env.CLAUDE_CODE_SESSION_ID?.trim();
  return key ? key.replaceAll(/[^\w-]/g, '_') : undefined;
};

const shownFile = (key: string) =>
  path.join(os.homedir(), resolveCliDirName(), 'exec-agent-files', `${key}.json`);

const readShown = (key: string): Record<string, number> => {
  try {
    const parsed = JSON.parse(readFileSync(shownFile(key), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

/** Atomic, so two concurrent execs never leave half-written JSON. Never throws. */
const writeShown = (key: string, shown: Record<string, number>) => {
  try {
    const file = shownFile(key);
    mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
    // Every conversation leaves a file; drop those whose entries all expired.
    pruneStale(path.dirname(file), Date.now(), SHOWN_TTL_MS);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(shown), { mode: 0o600 });
    renameSync(temp, file);
  } catch {
    // ignore: the files are shown again next time
  }
};

const digest = (...parts: string[]) =>
  createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 32);

const escapeAttr = (value: string) => value.replaceAll('"', '&quot;');

/**
 * Local side: what to print for `response`, or `''` when nothing was found.
 * Files and skills this conversation was shown in the last
 * {@link SHOWN_TTL_MS} collapse to one reminder line, so repeated commands in
 * one tree stay quiet while a compacted context can still tell they exist.
 */
export const renderAgentFiles = (
  response: AgentFilesResponse,
  options: { deviceId: string; now?: number; sessionKey?: string },
): string => {
  const { deviceId, sessionKey } = options;
  const now = options.now ?? Date.now();
  const shown = sessionKey ? readShown(sessionKey) : {};
  const isFresh = (id: string) => {
    const at = shown[id];
    return typeof at === 'number' && now - at < SHOWN_TTL_MS;
  };

  const instructionIds = response.instructions.map((item) =>
    digest(deviceId, item.path, item.content),
  );
  const skillIds = response.skills.map((skill) => digest(deviceId, skill.path, skill.description));
  const instructions = response.instructions.filter((_, i) => !isFresh(instructionIds[i]));
  const skills = response.skills.filter((_, i) => !isFresh(skillIds[i]));
  // Paths for instruction files, a count for skills: a repository can hold a
  // hundred skills, and listing them again would undo the deduplication.
  const repeatedPaths = response.instructions
    .filter((_, i) => isFresh(instructionIds[i]))
    .map((item) => item.path);
  const repeatedSkills = response.skills.length - skills.length;
  const repeated = [
    ...repeatedPaths,
    ...(repeatedSkills > 0 ? [`${repeatedSkills} skill${repeatedSkills === 1 ? '' : 's'}`] : []),
  ];
  if (instructions.length === 0 && skills.length === 0 && repeated.length === 0) return '';

  const parts = [`<device_agent_files device="${escapeAttr(deviceId)}">`];
  if (instructions.length > 0 || skills.length > 0) {
    parts.push(
      'Agent files on the device for the directories this command worked in. Follow them for work under their directories; the more specific file wins where they disagree.',
    );
  }

  // Files come root first; the budget is spent nearest first so a long
  // parent file cannot crowd out the most specific one.
  let remaining = MAX_INSTRUCTION_CHARS;
  const shownLengths = instructions
    .map((item) => item.content.length)
    .reverse()
    .map((length) => {
      const take = Math.min(length, remaining);
      remaining -= take;
      return take;
    })
    .reverse();
  for (const [index, item] of instructions.entries()) {
    const text = item.content.slice(0, shownLengths[index]);
    const note =
      text.length === item.content.length
        ? ''
        : `\n[Truncated. Read ${item.path} on the device for the rest.]`;
    parts.push(
      `<project_instructions source="${escapeAttr(item.source)}" path="${escapeAttr(item.path)}">\n${text}${note}\n</project_instructions>`,
    );
  }

  if (skills.length > 0) {
    parts.push(
      'Skills under these directories (to use one, read its SKILL.md on the device and follow it):',
      ...skills.map((skill) => `- ${skill.name}: ${skill.description} (${skill.path})`),
    );
  }
  if (repeated.length > 0) {
    parts.push(`Already shown earlier in this conversation: ${repeated.join(', ')}`);
  }
  parts.push('</device_agent_files>');

  if (sessionKey && (instructions.length > 0 || skills.length > 0)) {
    const next: Record<string, number> = {};
    for (const [id, at] of Object.entries(shown)) if (now - at < SHOWN_TTL_MS) next[id] = at;
    response.instructions.forEach((_, i) => {
      if (!isFresh(instructionIds[i])) next[instructionIds[i]] = now;
    });
    response.skills.forEach((_, i) => {
      if (!isFresh(skillIds[i])) next[skillIds[i]] = now;
    });
    writeShown(sessionKey, next);
  }

  return `${parts.join('\n')}\n`;
};
