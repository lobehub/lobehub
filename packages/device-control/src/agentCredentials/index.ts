export { checkAgentCredential, type CheckAgentCredentialOptions } from './check';
export {
  AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE,
  assertOutsideAgentCredentialRoot,
  assertOutsideProtectedRoots,
  isPathInsideAgentCredentialRoot,
  localSystemToolGuardedPaths,
} from './pathGuard';
export {
  AGENT_CREDENTIAL_RUN_DIR_ENV,
  type AgentCredentialRunLease,
  trackAgentCredentialRun,
} from './runLease';
export {
  type AgentCredentialSpawnEnv,
  ANTIGRAVITY_CREDENTIAL_OVERRIDDEN_ENV,
  type AntigravityLoopbackRunSecret,
  resolveAgentCredentialSpawnEnv,
  type ResolveAgentCredentialSpawnEnvOptions,
  resolveRunCredentialSpawnEnv,
} from './spawnEnv';
export {
  type AgentCredentialStoreOptions,
  defaultAgentCredentialRootDir,
  installAgentCredential,
  removeAgentCredential,
} from './store';
