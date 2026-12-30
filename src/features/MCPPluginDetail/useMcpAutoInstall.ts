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
  // Keyed by identifier: the detail page can switch servers without remounting.
  const handledRef = useRef<string | null>(null);
  /** The server whose install this request started; open its chat once it lands. */
  const chatWhenInstalledRef = useRef<string | null>(null);
  // `install` is usually recreated each render; read the latest without re-running.
  const installRef = useRef(install);
  installRef.current = install;

  useEffect(() => {
    if (!enabled || !identifier || handledRef.current === identifier) return;

    const action = resolveMcpAutoInstallAction({ allowed, installed, ready: ready && !!startChat });
    if (action === 'wait') return;

    handledRef.current = identifier;
    onHandled?.();
    if (action === 'skip') return;

    if (action === 'chat') {
      // Open it here: `installed` may have settled before `ready`, so the
      // effect below would not run again to pick up a flag set now.
      chatWhenInstalledRef.current = null;
      startChat!(identifier, name || identifier);
      onStartChat?.();
      return;
    }

    chatWhenInstalledRef.current = identifier;
    void installRef.current();
  }, [allowed, enabled, identifier, installed, name, onHandled, onStartChat, ready, startChat]);

  useEffect(() => {
    if (!identifier || chatWhenInstalledRef.current !== identifier || !installed || !startChat)
      return;
    chatWhenInstalledRef.current = null;
    startChat(identifier, name || identifier);
    onStartChat?.();
  }, [identifier, installed, name, onStartChat, startChat]);
};
