import type {
  ChatTopicMetadata,
  HeteroSessionCarryoverFields,
  UpdateTopicMetadataInput,
} from '@lobechat/types';

/** Bare values that only hold on the machine they were written on. */
const MACHINE_BOUND_CLEARED: Record<keyof HeteroSessionCarryoverFields, undefined> = {
  heteroSessionBindingKey: undefined,
  heteroSessionBindingKeyByWorkingDirectory: undefined,
  heteroSessionId: undefined,
  heteroSessionIdByWorkingDirectory: undefined,
  workingDirectory: undefined,
  workingDirectoryConfig: undefined,
};

const pickMachineBound = (
  metadata: ChatTopicMetadata | undefined,
): HeteroSessionCarryoverFields | undefined => {
  if (!metadata) return;
  const fields: HeteroSessionCarryoverFields = {
    heteroSessionBindingKey: metadata.heteroSessionBindingKey,
    heteroSessionBindingKeyByWorkingDirectory: metadata.heteroSessionBindingKeyByWorkingDirectory,
    heteroSessionId: metadata.heteroSessionId,
    heteroSessionIdByWorkingDirectory: metadata.heteroSessionIdByWorkingDirectory,
    workingDirectory: metadata.workingDirectory,
    workingDirectoryConfig: metadata.workingDirectoryConfig,
  };
  return Object.values(fields).some((value) => value !== undefined && value !== '')
    ? fields
    : undefined;
};

/**
 * The topic metadata patch that moves a conversation to another execution
 * target (`nextMachineId` is undefined for one that names no machine).
 *
 * The old machine's cwd and CLI session do not hold where the topic goes next,
 * so they leave the live fields. Instead of being dropped they are stashed in
 * `heteroSessionCarryover`, which the first run on the new machine restores
 * from. Until that run:
 * - moving back to the machine the stash came from puts it back untouched, so
 *   the original session resumes natively and nothing is rebuilt;
 * - moving on elsewhere keeps the stash as it is, since nothing has run on the
 *   machine being left.
 */
export const buildTopicMachineMovePatch = (
  metadata: ChatTopicMetadata | undefined,
  fromDeviceId: string | undefined,
  nextMachineId: string | undefined,
): UpdateTopicMetadataInput => {
  const pending = metadata?.heteroSessionCarryover;

  if (pending && nextMachineId && nextMachineId === pending.fromDeviceId) {
    const { fromDeviceId: _fromDeviceId, ...fields } = pending;
    return {
      ...MACHINE_BOUND_CLEARED,
      ...fields,
      boundDeviceId: nextMachineId,
      heteroSessionCarryover: undefined,
    };
  }

  const leaving = pending ? undefined : pickMachineBound(metadata);
  return {
    ...MACHINE_BOUND_CLEARED,
    boundDeviceId: nextMachineId,
    heteroSessionCarryover:
      pending ?? (fromDeviceId && leaving ? { ...leaving, fromDeviceId } : undefined),
  };
};
