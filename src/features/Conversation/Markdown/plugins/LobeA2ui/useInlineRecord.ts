import type { A2uiSurfaceRecord } from '@lobehub/a2ui';
import { parseActionMessage } from '@lobehub/a2ui/action';
import { useMemo, useRef } from 'react';

export const useInlineRecord = (record: A2uiSurfaceRecord | undefined, actionMessage?: string) => {
  const latestAction = useRef(actionMessage);
  latestAction.current = actionMessage;

  // Reads the action only when the record changes: a new record object would replay the card
  // from its starting data and wipe what the person just entered.
  return useMemo(() => {
    if (!record) return;
    const action = latestAction.current ? parseActionMessage(latestAction.current) : undefined;
    return action ? { ...record, state: { action, status: 'submitted' as const } } : record;
  }, [record]);
};
