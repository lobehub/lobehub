import type { SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime';
import { getSrtWinPath } from '@anthropic-ai/sandbox-runtime';

import { normalizeSandboxPolicy } from './policy';
import { resolveEffectiveSrtWin } from './srtWinStaging';
import type { SandboxPolicy } from './types';

/**
 * Point the backend at the same helper the capability probe validated. See
 * {@link resolveEffectiveSrtWin} — leaving the backend to resolve its own
 * package-relative path lands inside `app.asar` once bundled, and a per-user
 * install puts the shipped copy somewhere the sandbox account cannot read.
 *
 * Silent no-op off Windows, and when no helper can be found at all — the
 * backend then fails loudly at launch rather than being told a path that does
 * not exist.
 */
const resolveWindowsConfig = (): SandboxRuntimeConfig['windows'] => {
  if (process.platform !== 'win32') return undefined;
  try {
    const path = resolveEffectiveSrtWin(getSrtWinPath);
    return path ? { srtWin: { path } } : undefined;
  } catch {
    return undefined;
  }
};

/**
 * macOS: SecureTransport (the system curl, and anything on the Security framework) asks this
 * agent to apply the system trust settings while it verifies a TLS chain. The backend's profile
 * does not allow it, so inside the sandbox a chain that needs those settings — for example
 * Cloudflare certificates under the SSL.com 2022 roots — fails with "unable to get local issuer
 * certificate" although the same request verifies outside. It evaluates trust and does not fetch
 * anything for the caller (unlike `trustd.agent`, which stays closed), so it is opened only while
 * the sandbox may use the network. Ignored on other platforms.
 */
export const MACOS_TRUST_EVALUATION_SERVICE = 'com.apple.TrustEvaluationAgent';

export const createSrtConfig = (input: SandboxPolicy): SandboxRuntimeConfig => {
  const policy = normalizeSandboxPolicy(input);
  const windows = resolveWindowsConfig();

  return {
    ...(windows ? { windows } : {}),
    filesystem: {
      allowRead: [...(policy.readableRoots ?? [])],
      allowWrite: [...policy.writableRoots],
      allowGitConfig: false,
      denyRead: [...(policy.deniedReadRoots ?? [])],
      denyWrite: [...(policy.deniedWriteRoots ?? [])],
    },
    network: {
      allowedDomains: policy.allowNetwork ? [...(policy.allowedNetworkDomains ?? [])] : [],
      allowAllUnixSockets: false,
      allowLocalBinding: false,
      ...(policy.allowNetwork && { allowMachLookup: [MACOS_TRUST_EVALUATION_SERVICE] }),
      allowUnixSockets: [],
      deniedDomains: [],
      strictAllowlist: true,
    },
    allowAppleEvents: false,
    allowPty: false,
    enableWeakerNestedSandbox: false,
    enableWeakerNetworkIsolation: false,
  };
};
