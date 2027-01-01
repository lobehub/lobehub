import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';

import { showPairNudge } from '../Pairing/PairNudge';
import { askToTurnOnRemoteControl } from './TurnOnDialog';
import { useRemoteControlStatus } from './useRemoteControlStatus';

const ISSUE_KEYS = {
  otherAccount: 'streaming.remoteControl.issue.otherAccount',
  otherUser: 'streaming.remoteControl.issue.otherUser',
  outdated: 'streaming.remoteControl.issue.outdated',
} as const;

/**
 * The "Allow remote control of this PC" switch. Turning it on explains first, then installs the
 * service through one UAC prompt (or starts it again); a No there leaves it off with a way to try
 * again. Turning it off stops the service, no prompt. While it is on, `statusKey` says whether it
 * works for this account now, and if not, why.
 *
 * `labEnabled`: the Remote view lab. Without it the switch shows only while the service is
 * installed, so remote control can always be turned off where it was turned on.
 */
export const useRemoteControlSwitch = (labEnabled: boolean) => {
  const { t } = useTranslation('device');
  const { data: status, mutate } = useRemoteControlStatus();
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);

  const installed = status?.state === 'running' || status?.state === 'stopped';
  const visible = !!status?.supported && (labEnabled || installed);
  const on = status?.state === 'running';

  const turnOn = async () => {
    if (!status) return;
    // Installed for this account (turned off before): no UAC this time, so nothing to explain.
    if (!status.startsWithoutPrompt && !(await askToTurnOnRemoteControl(status.admin))) return;
    setBusy(true);
    setDenied(false);
    try {
      const result = await electronStreamingService.enableRemoteControl();
      // Now is when the other devices are at hand: offer to pair them for when nobody is here.
      if (result.ok) showPairNudge();
      if (!result.ok) {
        if (result.reason === 'denied') setDenied(true);
        else
          toast.error(
            t(
              result.reason === 'not_signed_in'
                ? 'streaming.remoteControl.notSignedIn'
                : 'streaming.remoteControl.failed',
            ),
          );
      }
    } finally {
      await mutate();
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      await electronStreamingService.disableRemoteControl();
    } finally {
      await mutate();
      setBusy(false);
    }
  };

  return {
    busy,
    /** Windows was told No: off, with a way to try again. */
    denied: denied && !on,
    /** Something is wrong while it is on: the status line warns instead of confirming. */
    issue: on ? status?.issue : undefined,
    on,
    /** The line under the switch while it is on. */
    statusKey: on
      ? status?.issue
        ? ISSUE_KEYS[status.issue]
        : ('streaming.remoteControl.running' as const)
      : undefined,
    turnOff,
    turnOn,
    visible,
  };
};
