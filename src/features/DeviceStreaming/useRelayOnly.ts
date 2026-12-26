import { useDevDockStore } from '@/features/DevDock/store';
import { useDevDockMounted } from '@/hooks/useDevDockMounted';

/**
 * DevDock's "Remote view via TURN only". The switch outlives DevDock access in storage, so it
 * counts only while DevDock itself may show.
 */
export const useRelayOnly = () => {
  const available = useDevDockMounted();
  const enabled = useDevDockStore((s) => s.streamRelayOnly);

  return available && enabled;
};
