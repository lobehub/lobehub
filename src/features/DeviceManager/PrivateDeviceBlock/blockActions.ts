import type { PrivateDeviceBlock } from '@/features/HeterogeneousAgent/ExecutionEnvironment/heteroTargetSelection';

export type PrivateDeviceBlockAction = 'letMembersChoose' | 'publish';

export const getPrivateDeviceBlockActions = ({
  block,
  isEnroller,
}: {
  block: PrivateDeviceBlock;
  isEnroller: boolean;
}): PrivateDeviceBlockAction[] => {
  const actions: PrivateDeviceBlockAction[] = [];
  if (isEnroller) actions.push('publish');
  if (block === 'fixed') actions.push('letMembersChoose');
  return actions;
};
