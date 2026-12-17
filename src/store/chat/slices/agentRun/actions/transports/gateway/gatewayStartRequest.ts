import { aiAgentService } from '@/services/aiAgent';

/**
 * Whether an interrupt result proves the run stopped.
 *
 * Device confirmation is authoritative for local heterogeneous agents because
 * their server runtime may already be absent while the native process still
 * needs to release its writer. Other runtimes fall back to the service result.
 */
export const isInterruptConfirmed = (
  result: { deviceCancellationConfirmed?: boolean; success?: boolean } | null | undefined,
): boolean => !!(result?.deviceCancellationConfirmed ?? result?.success);

/** Interrupts a gateway operation and rejects when its physical shutdown is unconfirmed. */
export const interruptGatewayTaskOrThrow = async (
  params: Parameters<typeof aiAgentService.interruptTask>[0],
): Promise<void> => {
  const result = await aiAgentService.interruptTask(params);

  if (!isInterruptConfirmed(result)) {
    throw new Error(
      `Gateway operation ${params.operationId ?? 'unknown'} cancellation unconfirmed`,
    );
  }
};
