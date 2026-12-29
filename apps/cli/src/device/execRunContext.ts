import { createLambdaClient } from '../api/client';
import { resolveWorkspaceId } from '../api/workspace';
import { parseJwtPayload } from '../auth/source';
import { isMissingProcedure } from '../utils/error';
import { awaitExecApproval, needsExecApproval } from './execToken';

type Auth = { serverUrl: string; token: string; tokenType: 'apiKey' | 'jwt' | 'serviceToken' };

type ExecRunContext = {
  env: Record<string, string>;
  mode: 'delegated' | 'local-only';
  workspaceId?: string;
};

// Only the explicit missing *route* is evidence of an old server. A missing
// device, an auth/grant refusal, a transport error or another missing endpoint
// must not turn a failed delegation into an ordinary exec.
const isUnsupportedRunContext = (error: unknown): boolean =>
  isMissingProcedure(error) &&
  /^No (?:["']mutation["']-)?procedure(?: found)? on path ["']device\.mintDeviceRunContext["']$/.test(
    (error as Error).message,
  );

// A credential file takes precedence over the JWT in the nested lh binary.
// Other inherited run-specific lease or attribution fields also belong to a
// different run and must not be used by the delegated process.
const clearedIdentityKeys = [
  'LOBEHUB_JWT_FILE',
  'LOBEHUB_AGENT_CREDENTIAL_RUN_DIR',
  'LOBEHUB_ANTIGRAVITY_GEMINI_DIR',
  'LOBEHUB_ASSISTANT_MESSAGE_ID',
  'LOBEHUB_TASK_ID',
] as const;
const clearedIdentity = Object.fromEntries(clearedIdentityKeys.map((key) => [key, '']));

const reservedContextKeys = [
  'LOBEHUB_AGENT_ID',
  'LOBEHUB_DEVICE_ID',
  'LOBEHUB_MODEL',
  'LOBEHUB_OPERATION_ID',
  'LOBEHUB_PROVIDER',
  'LOBEHUB_TOPIC_ID',
  'LOBEHUB_WORKSPACE_ID',
] as const;

const checkContextOverrides = (env: Record<string, string>, canonical: Record<string, string>) => {
  for (const key of reservedContextKeys) {
    if (key in env && env[key] !== canonical[key])
      throw new Error(`Agent-run exec cannot override ${key}.`);
  }
};

/**
 * Only an agent-run exec opts into this. No ordinary login/session or arbitrary
 * shell variables are copied. The destination's own login is never consulted.
 */
export const resolveExecRunContext = async (params: {
  auth: Auth;
  command: string;
  deviceId: string;
  env: Record<string, string>;
  gatewayOverride?: string;
  workspaceId?: string;
}): Promise<ExecRunContext | undefined> => {
  const token = parseJwtPayload(params.auth.token);
  // The issuer opts into the new feature by supplying a signed delegation
  // claim, or a caller-capable operation identity. Other authentication modes
  // (including old sandbox tokens and ordinary Desktop runs) keep exactly the
  // former exec path even if they carry ambient topic/operation markers.
  const signedOperation =
    token?.purpose === 'cli-sandbox'
      ? token.device_exec_operation_id
      : token?.purpose === 'hetero-operation' &&
          Array.isArray(token.capabilities) &&
          token.capabilities.includes('caller:act')
        ? token.operation_id
        : undefined;
  if (typeof signedOperation !== 'string' || !signedOperation) return undefined;

  const ambientOperation = process.env.LOBEHUB_OPERATION_ID;
  if (ambientOperation && signedOperation !== ambientOperation)
    throw new Error('Agent-run exec cannot switch the operation of its execution.');
  const operationId = signedOperation;
  if (!process.env.LOBEHUB_JWT || params.auth.token !== process.env.LOBEHUB_JWT)
    throw new Error(
      'An active agent run and its own LobeHub sign-in are required for device exec.',
    );
  if (params.gatewayOverride)
    throw new Error('Agent-run exec uses the gateway discovered from its authenticated server.');

  // Decode only for routing; the server verifies the signature and checks the
  // claim against the durable operation. A missing ambient workspace does not
  // turn a workspace run into personal mode.
  const signedScope =
    token?.purpose === 'cli-sandbox'
      ? token.device_exec_workspace_id
      : token?.purpose === 'hetero-operation'
        ? (token.workspace_id ?? '')
        : undefined;
  const ambient = resolveWorkspaceId();
  const workspaceId =
    typeof signedScope === 'string'
      ? signedScope === 'personal'
        ? undefined
        : signedScope || undefined
      : ambient;
  if (
    (process.env.LOBEHUB_WORKSPACE_ID && ambient !== workspaceId) ||
    (params.workspaceId !== undefined && params.workspaceId !== workspaceId)
  )
    throw new Error('Agent-run exec cannot switch the workspace of its execution.');

  // Sensitive values must not come from command arguments, history or the
  // originating agent's full user JWT. Existing skills may still explicitly
  // pass matching non-secret IDs, which are checked below.
  if (
    'LOBEHUB_JWT' in params.env ||
    'LOBEHUB_SERVER' in params.env ||
    clearedIdentityKeys.some((key) => key in params.env)
  )
    throw new Error('Agent-run exec supplies its own LobeHub sign-in and server.');
  const topicId = process.env.LOBEHUB_TOPIC_ID || undefined;
  const legacy = (): ExecRunContext => {
    // Older application servers may still execute local-only commands. Mark the
    // child as inside this run and explicitly clear any device-daemon JWT, so
    // nested lh calls fail closed rather than borrowing the machine's login.
    const metadata: Record<(typeof reservedContextKeys)[number], string> = {
      LOBEHUB_AGENT_ID: process.env.LOBEHUB_AGENT_ID ?? '',
      LOBEHUB_DEVICE_ID: params.deviceId,
      LOBEHUB_MODEL: process.env.LOBEHUB_MODEL ?? '',
      LOBEHUB_OPERATION_ID: operationId,
      LOBEHUB_PROVIDER: process.env.LOBEHUB_PROVIDER ?? '',
      LOBEHUB_TOPIC_ID: topicId ?? '',
      LOBEHUB_WORKSPACE_ID: workspaceId ?? '',
    };
    checkContextOverrides(params.env, metadata);
    return {
      env: {
        ...params.env,
        ...metadata,
        ...clearedIdentity,
        LOBEHUB_JWT: '',
        LOBEHUB_SERVER: params.auth.serverUrl,
      },
      mode: 'local-only',
      workspaceId,
    };
  };
  const client = createLambdaClient(params.auth, workspaceId);
  const request = () =>
    client.device.mintDeviceRunContext.mutate({
      deviceId: params.deviceId,
      operationId,
      topicId,
    });

  let context: Awaited<ReturnType<typeof request>>;
  try {
    context = await request();
  } catch (error) {
    if (isUnsupportedRunContext(error)) return legacy();
    if (!workspaceId || !needsExecApproval(error)) throw error;
    await awaitExecApproval(params.auth, workspaceId, params.deviceId, { command: params.command });
    context = await request();
  }

  if (
    context.operationId !== operationId ||
    (topicId && context.topicId !== topicId) ||
    context.deviceId !== params.deviceId ||
    context.workspaceId !== (workspaceId ?? '') ||
    !context.runToken
  )
    throw new Error('The server returned a device run context outside the requested scope.');

  const contextEnv: Record<(typeof reservedContextKeys)[number], string> = {
    LOBEHUB_AGENT_ID: context.agentId,
    LOBEHUB_DEVICE_ID: context.deviceId,
    LOBEHUB_MODEL: context.model,
    LOBEHUB_OPERATION_ID: context.operationId,
    LOBEHUB_PROVIDER: context.provider,
    LOBEHUB_TOPIC_ID: context.topicId,
    LOBEHUB_WORKSPACE_ID: context.workspaceId,
  };
  checkContextOverrides(params.env, contextEnv);

  return {
    env: {
      ...params.env,
      ...contextEnv,
      ...clearedIdentity,
      LOBEHUB_JWT: context.runToken,
      LOBEHUB_SERVER: params.auth.serverUrl,
    },
    mode: 'delegated',
    workspaceId,
  };
};
