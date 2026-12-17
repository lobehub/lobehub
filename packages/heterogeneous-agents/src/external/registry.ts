import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import type { ExternalAgentRegistration } from '@lobechat/types';
import { ExternalAgentRegistrationSchema } from '@lobechat/types';

/**
 * The device-side registry of external agents a person connected themselves: one JSON file per
 * agent under `~/.lobehub/external-agents/<id>.json`. The file is the only place an agent's
 * command lives — an agent row on the server names it by id, so whoever can edit the row can
 * pick among the agents this machine's owner registered, never make the machine run something
 * new. Node only (`lh connect`, Electron main).
 */

/** Lowercase slug, so an id is a safe file name everywhere and reads well in a prompt. */
export const EXTERNAL_AGENT_ID_PATTERN = /^[\da-z][\da-z-]{0,63}$/;

export const isValidExternalAgentId = (id: string) => EXTERNAL_AGENT_ID_PATTERN.test(id);

/** A registry id derived from a display name: `"Dot Bot"` → `dot-bot`. */
export const toExternalAgentId = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replaceAll(/[^\da-z]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 64);

/**
 * Shared by the CLI and the desktop app on one machine. `LOBEHUB_CLI_HOME` moves it with the
 * rest of the CLI's state, as it does for credentials; an absolute value is used as is.
 */
export const resolveExternalAgentRegistryDir = (
  dirName = process.env.LOBEHUB_CLI_HOME?.trim() || '.lobehub',
) => path.resolve(homedir(), dirName, 'external-agents');

const fileFor = (id: string, dir: string) => {
  if (!isValidExternalAgentId(id)) throw new Error(`Invalid external agent id: "${id}"`);
  return path.join(dir, `${id}.json`);
};

export const readExternalAgentRegistration = (
  id: string,
  dir = resolveExternalAgentRegistryDir(),
): ExternalAgentRegistration | undefined => {
  if (!isValidExternalAgentId(id)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(fileFor(id, dir), 'utf8'));
    const parsed = ExternalAgentRegistrationSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return;
  }
};

export const writeExternalAgentRegistration = (
  id: string,
  registration: ExternalAgentRegistration,
  dir = resolveExternalAgentRegistryDir(),
): string => {
  const file = fileFor(id, dir);
  const valid = ExternalAgentRegistrationSchema.parse(registration);
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(valid, null, 2)}\n`, { mode: 0o600 });
  return file;
};

export const removeExternalAgentRegistration = (
  id: string,
  dir = resolveExternalAgentRegistryDir(),
): boolean => {
  try {
    fs.unlinkSync(fileFor(id, dir));
    return true;
  } catch {
    return false;
  }
};

/** Every well-formed registration; a malformed file is skipped rather than failing the list. */
export const listExternalAgentRegistrations = (
  dir = resolveExternalAgentRegistryDir(),
): { id: string; registration: ExternalAgentRegistration }[] => {
  let names: string[];
  try {
    names = fs.readdirSync(/* turbopackIgnore: true */ dir);
  } catch {
    return [];
  }

  return names
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .sort()
    .flatMap((id) => {
      const registration = readExternalAgentRegistration(id, dir);
      return registration ? [{ id, registration }] : [];
    });
};
