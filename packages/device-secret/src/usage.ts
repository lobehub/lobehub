import type { AscTarget } from '@lobechat/secret-channel';

/** How the device may use an opened secret. Only typing into an input the OS hides. */
export type SecretUsage =
  /** Type into the focused system password field (macOS `AXSecureTextField`). */
  | 'type:secure-field'
  /** Type into a terminal whose foreground program reads a password with echo off. */
  | 'type:terminal-password';

/** ASC target kind for a password field the device observed (not in the ASC registry). */
export const SECURE_FIELD_TARGET_KIND = 'secure-field';

/** ASC target kinds this device types into a terminal for. */
const TERMINAL_TARGET_KINDS = new Set(['sudo', 'ssh', 'pty-prompt']);

/** The usage a request's target allows, or undefined when this device cannot serve it. */
export const usageForTarget = (kind: string): SecretUsage | undefined => {
  if (kind === SECURE_FIELD_TARGET_KIND) return 'type:secure-field';
  if (TERMINAL_TARGET_KINDS.has(kind)) return 'type:terminal-password';
  return undefined;
};

/** The part of a signed request's target the device checks again right before typing. */
export type BoundTarget = Pick<AscTarget, 'argvHash' | 'exePath' | 'kind'>;
