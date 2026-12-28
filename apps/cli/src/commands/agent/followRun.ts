import { getTrpcClient } from '../../api/client';
import { resolveAgentStreamAuthInfo } from '../../api/http';
import { resolveAgentGatewayUrl } from '../../settings';
import type { AgentRunOutcome } from '../../utils/agentRunOutcome';
import { describeOutcome } from '../../utils/agentRunOutcome';
import { streamAgentEvents } from '../../utils/agentStream';
import {
  AgentGatewayUnavailableError,
  AgentJournalUnsupportedError,
  AgentStreamHistoryError,
} from '../../utils/agentStreamTransport';
import { log } from '../../utils/logger';
import { supportsGatewayProtocolV2 } from './gatewayProtocol';
import { probeRunOutcome } from './runStatus';

interface FollowAgentRunOptions {
  json?: boolean;
  jsonl?: boolean;
  /** See `streamAgentEvents`; omit for runs where long silence is healthy. */
  onStall?: () => Promise<AgentRunOutcome | undefined>;
  verbose?: boolean;
}

/**
 * tRPC answers a procedure the server does not implement with `NOT_FOUND` and
 * the path in the message. The CLI ships independently of the server, so an
 * upgraded CLI against an older self-hosted server hits exactly this.
 */
const MISSING_PROCEDURE = /no procedure|not found on path/i;

const isMissingJournalProcedure = (error: unknown) =>
  MISSING_PROCEDURE.test(String((error as { message?: string })?.message ?? error));

/** The server drops a run's events and its live state in no fixed order; let both be gone. */
const STATUS_RECHECK_DELAY_MS = 500;

/**
 * Whether a run whose event history is gone is known to have failed. A run the
 * server gave up loses its events together with its live state, but its status
 * still says so. Any other answer stays unconfirmed: the output shown so far may
 * be incomplete, so it must not count as a success.
 */
const readFailureWithoutHistory = async (
  operationId: string,
  json?: boolean,
): Promise<AgentRunOutcome | undefined> => {
  try {
    const client = await getTrpcClient();
    let outcome = await probeRunOutcome(client, operationId, { json });
    if (!outcome) {
      await new Promise((resolve) => setTimeout(resolve, STATUS_RECHECK_DELAY_MS));
      outcome = await probeRunOutcome(client, operationId, { json });
    }
    return outcome?.kind === 'failed' || outcome?.kind === 'interrupted' ? outcome : undefined;
  } catch (error) {
    log.debug(`Run status read failed: ${(error as Error).message}`);
    return undefined;
  }
};

/**
 * Follow a started operation until its terminal event and render it.
 *
 * An incomplete event history resolves as an `unknown` outcome (exit 3), never
 * a success, unless the run's status says that it failed. Other errors (no gateway configured, or a server without the
 * journal endpoint) reject so the caller can choose a fallback.
 */
export const followAgentRun = async (
  operationId: string,
  options: FollowAgentRunOptions = {},
): Promise<AgentRunOutcome> => {
  const gatewayUrl = resolveAgentGatewayUrl();
  if (!gatewayUrl) throw new Error('Agent gateway URL is not configured');

  // Protocol 2 when the server's Gateway has it: one per-user socket, minted
  // per dial. Followed without `clientProtocol: 2` on purpose — the CLI renders
  // the journal's message snapshots, not the web's message patches.
  const getGatewayUserToken = (await supportsGatewayProtocolV2(await getTrpcClient(), gatewayUrl))
    ? async () => (await (await getTrpcClient()).aiAgent.issueGatewayUserToken.query()).token
    : undefined;

  try {
    const outcome = await streamAgentEvents({
      ...options,
      gatewayUrl,
      getAuth: () => resolveAgentStreamAuthInfo(),
      getGatewayUserToken,
      operationId,
      // The cached client resolves stored credentials per request, so pages
      // read after a token refresh still authenticate.
      readHistory: async (cursor, signal) => {
        try {
          return await (
            await getTrpcClient()
          ).aiAgent.getOperationStreamHistory.query({ cursor, operationId }, { signal });
        } catch (error) {
          // Server predates the journal: no event stream can be produced, but the
          // run is still observable through status polling.
          if (isMissingJournalProcedure(error))
            throw new AgentJournalUnsupportedError(
              'This server has no agent event journal (getOperationStreamHistory); the CLI is newer than the server',
            );
          throw error;
        }
      },
    });
    return outcome ?? { kind: 'unknown' };
  } catch (error) {
    // A missing journal is a compatibility gap, not a lost history: let the
    // caller degrade to polling instead of exiting with an unknown outcome.
    if (error instanceof AgentJournalUnsupportedError) throw error;
    // The Gateway never came back while the run was quiet. The journal and the
    // status endpoint may still be healthy, so this is not an unconfirmable
    // history either — reject so the caller can keep polling instead of
    // reporting `unknown` and skipping its fallback.
    if (error instanceof AgentGatewayUnavailableError) throw error;
    if (!(error instanceof AgentStreamHistoryError)) throw error;
    log.error(error.message);
    const failure = await readFailureWithoutHistory(operationId, options.json);
    if (!failure) return { kind: 'unknown' };
    // stdout carries only events in JSON mode.
    if (options.json) log.error(describeOutcome(failure));
    else console.log(describeOutcome(failure));
    return failure;
  }
};
