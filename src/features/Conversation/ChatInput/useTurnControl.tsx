'use client';

import { nanoid } from 'nanoid';
import { type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import { SWRConfig } from 'swr';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useClientDataSWR } from '@/libs/swr';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

// Private prompts, approval capabilities and previews must never enter the
// app's persistent cache. Changing the scope also unmounts the old form and
// its partially entered answers, even when action ids happen to repeat.
const memory = { provider: () => new Map() };

export const LoopControlScope = ({
  children,
  client,
  identity,
}: {
  children: ReactNode;
  client?: object;
  identity: string;
}) => {
  const userId = useUserStore(userProfileSelectors.userId);
  const workspaceId = useActiveWorkspaceId();
  const instance = useMemo(() => client && nanoid(), [client]);
  const key = JSON.stringify([userId, workspaceId, instance, identity]);
  return (
    <SWRConfig key={key} value={memory}>
      {children}
    </SWRConfig>
  );
};

interface Options<T> {
  onError?: (error: unknown) => void;
  onSuccess?: (data: T) => void;
  revalidateOnFocus?: boolean;
  revalidateOnReconnect?: boolean;
}

/** Read inside a LoopControlScope. SWR owns deduplication and refresh. An
 * unsuccessful authorization check invalidates any cached actionable UI. */
export function useLoopControl<T>(
  key: string | null,
  read: (signal: AbortSignal) => Promise<T>,
  options: Options<T> = {},
) {
  const attached = useRef<string | null>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => {
    attached.current = key;
    return () => {
      attached.current = null;
      const request = pending.current;
      // StrictMode reattaches synchronously to the same in-flight SWR read.
      queueMicrotask(() => {
        if (attached.current !== key) request?.abort();
      });
    };
  }, [key]);

  const { data, error, isLoading, isValidating, mutate } = useClientDataSWR<T | undefined, unknown>(
    key,
    async () => {
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      try {
        const value = await read(controller.signal);
        return controller.signal.aborted ? undefined : value;
      } catch (cause) {
        // SWR discards superseded results by request timestamp. A rejected
        // fetch, however, can overwrite the current request's error state.
        if (controller.signal.aborted) return;
        throw cause;
      }
    },
    {
      focusThrottleInterval: 0,
      keepPreviousData: false,
      onError: (cause) => {
        if (attached.current === key) options.onError?.(cause);
      },
      onSuccess: (value) => {
        if (attached.current === key && value !== undefined) options.onSuccess?.(value);
      },
      revalidateOnFocus: options.revalidateOnFocus ?? false,
      revalidateOnReconnect: options.revalidateOnReconnect ?? false,
      shouldRetryOnError: false,
    },
  );

  return { data: error ? undefined : data, error, isLoading, isValidating, mutate };
}
