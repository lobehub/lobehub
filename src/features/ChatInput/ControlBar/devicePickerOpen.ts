'use client';

import { createContext, use, useState } from 'react';

type DevicePickerOpenState = [open: boolean, setOpen: (open: boolean) => void];

/**
 * Lets a composer open its own device picker from elsewhere, e.g. the "Change
 * device" button on the offline notice above the input. Scoped to one composer,
 * so side-by-side conversations never open each other's picker.
 */
export const DevicePickerOpenContext = createContext<DevicePickerOpenState | undefined>(undefined);

/** The picker's open state: the composer's when it provides one, else the picker's own. */
export const useDevicePickerOpen = (): DevicePickerOpenState => {
  const own = useState(false);
  return use(DevicePickerOpenContext) ?? own;
};
