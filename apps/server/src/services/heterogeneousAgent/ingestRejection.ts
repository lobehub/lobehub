import debug from 'debug';

import type {
  AgentOperationModel,
  HeteroIngestRejectionMarker,
} from '@/database/models/agentOperation';

const log = debug('lobe-server:hetero-agent-service');

export interface IngestRejection {
  marker: HeteroIngestRejectionMarker;
  /**
   * A newer run took over the conversation while this one was still working, so
   * its end is neither a delivery nor a failure. Only for a run a person reads
   * in the conversation: a task or a parent run waits for a verdict from its
   * own run, and both start a new attempt on an error only.
   */
  superseded: boolean;
}

/**
 * Read back the refusal `heteroIngest` stamped on the operation, if any. Never
 * throws: a failed read must leave the producer's own verdict standing rather
 * than fabricate an outcome for a run that was fine.
 */
export const readIngestRejection = async (
  agentOperationModel: Pick<AgentOperationModel, 'findById'>,
  operationId: string,
): Promise<IngestRejection | undefined> => {
  try {
    const operation = await agentOperationModel.findById(operationId);
    const marker = (operation?.metadata as Record<string, unknown> | null | undefined)
      ?.heteroIngestRejection as HeteroIngestRejectionMarker | undefined;
    if (!marker || typeof marker !== 'object') return;

    return {
      marker,
      superseded: !!marker.supersededBy && !operation?.taskId && !operation?.parentOperationId,
    };
  } catch (err) {
    log('heteroFinish: failed to read ingest rejection op=%s (non-fatal): %O', operationId, err);
    return undefined;
  }
};
