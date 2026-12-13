import { useEffect, useRef } from 'react';

import { resolveMcpAutoInstallAction } from './useMcpInstallDeepLink';

interface UseMcpAutoInstallParams {
  /** The viewer may install and edit plugins. */
  allowed: boolean;
  /** An `?install=1` visit asked for the install-and-chat flow. */
  enabled?: boolean;
  identifier?: string;
  install: () => Promise<unknown> | unknown;
  installed: boolean;
  name?: string;
  /** Runs once the request is decided, so the caller can drop it from the URL. */
  onHandled?: () => void;
  onStartChat?: () => void;
  /** See `McpAutoInstallState.ready`. */
  ready: boolean;
  startChat?: (identifier: string, name: string) => void;
}

/**
 * Run an `?install=1` request at most once per mount: an installed server goes
 * straight to the chat, otherwise it is installed and the chat opens once it is.
 * An install that pauses for config or OAuth in the progress panel opens the
 * chat when the user finishes it and the server lands.
 */
export const useMcpAutoInstall = ({
  allowed,
  enabled,
  identifier,
  install,
  installed,
  name,
  onHandled,
  onStartChat,
  ready,
  startChat,
}: UseMcpAutoInstallParams) => {
  const handledRef = useRef(false);
  const chatWhenInstalledRef = useRef(false);
  // `install` is usually recreated each render; read the latest without re-running.
  const installRef = useRef(install);
  installRef.current = install;

  useEffect(() => {
    if (!enabled || handledRef.current || !identifier) return;

    const action = resolveMcpAutoInstallAction({ allowed, installed, ready: ready && !!startChat });
    if (action === 'wait') return;

    handledRef.current = true;
    onHandled?.();
    if (action === 'skip') return;

    chatWhenInstalledRef.current = true;
    if (action === 'install') void installRef.current();
  }, [allowed, enabled, identifier, installed, onHandled, ready, startChat]);

  useEffect(() => {
    if (!chatWhenInstalledRef.current || !installed || !startChat || !identifier) return;
    chatWhenInstalledRef.current = false;
    startChat(identifier, name || identifier);
    onStartChat?.();
  }, [identifier, installed, name, onStartChat, startChat]);
};
