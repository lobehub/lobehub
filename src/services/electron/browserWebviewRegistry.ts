import { ensureElectronIpc } from '@/utils/electron/ipc';

const BROWSER_PARTITION = 'persist:lobe-browser-app';
const HIDDEN_HOST_ID = 'lobe-browser-retained-webviews';
const PORTAL_ROOT_ID = 'lobe-ui-theme-app';
/**
 * Live guests across every conversation. Room for two conversations' worth of
 * tabs (see `MAX_BROWSER_TABS_PER_CONVERSATION`) before a cold one is evicted.
 */
export const MAX_RETAINED_BROWSER_WEBVIEWS = 12;
const RETAINED_IN_USE_GRACE_MS = 60_000;
const BOUNDS_POLL_INTERVAL_MS = 100;
const RESIZE_BRIDGE_WIDTH = 10;
/**
 * Where a guest waits while no pane shows it. It must stay inside the viewport:
 * Chromium stops compositing a guest moved off-screen, so `capturePage` then
 * hangs or rejects with `UnknownVizError` and `requestAnimationFrame` stalls —
 * a background agent could navigate and read such a page but never screenshot
 * it. Opacity 0 plus `pointer-events: none` keeps it invisible and inert.
 */
const PARKED_STYLE = {
  height: '800px',
  left: '0px',
  opacity: '0',
  pointerEvents: 'none',
  position: 'fixed',
  top: '0',
  width: '1200px',
} as const;
// `lobe-` is the published block prefix from @lobehub/ui v6.2; the `base-`
// names stay as a fallback until that release is what this app resolves.
const PANEL_SELECTOR = '.lobe-draggable-panel, .base-draggable-panel';
const RESIZE_HANDLE_SELECTOR = '.lobe-draggable-panel__handle, .base-draggable-panel-handle';

interface BrowserWebviewElement extends HTMLElement {
  getWebContentsId: () => number;
}

interface RetainedWebview {
  boundsFrame?: number;
  boundsPollTimer?: number;
  host?: HTMLElement;
  interactionBridge?: HTMLDivElement;
  lastBoundsKey?: string;
  /** Last panel size sent to the main process, so a fixed viewport refits on resize. */
  lastPanelSizeKey?: string;
  lastUsedAt: number;
  ready: Promise<BrowserWebviewElement>;
  resizeObserver?: ResizeObserver;
  restoreInteraction?: () => void;
  sessionId: string;
  syncBounds?: () => void;
  visible: boolean;
  webview: BrowserWebviewElement;
}

const getHiddenHost = () => {
  const existing = document.querySelector(`#${HIDDEN_HOST_ID}`);
  if (existing instanceof HTMLDivElement) return existing;

  const host = document.createElement('div');
  host.id = HIDDEN_HOST_ID;
  host.setAttribute('aria-hidden', 'true');
  Object.assign(host.style, {
    inset: '0',
    overflow: 'visible',
    pointerEvents: 'none',
    position: 'fixed',
  });
  // Keep the guest and application overlays in the same composition subtree.
  // Electron guests can otherwise paint above a portal even when the portal has
  // a larger CSS z-index. The theme root already contains the application
  // surface when this registry is first used; appending the guest here puts it
  // above that surface, while subsequently opened portals paint above the
  // guest. The host never moves again, so the browsing context stays intact.
  const portalRoot = document.querySelector(`#${PORTAL_ROOT_ID}`);
  if (portalRoot) portalRoot.append(host);
  else document.body.append(host);
  return host;
};

class BrowserWebviewRegistry {
  private retained = new Map<string, RetainedWebview>();

  async attach(sessionId: string, host: HTMLElement): Promise<BrowserWebviewElement> {
    const webview = await this.ensure(sessionId);
    const retained = this.retained.get(sessionId);
    if (retained) {
      this.stopBoundsSync(retained);
      retained.host = host;
      retained.lastUsedAt = Date.now();
      retained.visible = true;
      retained.syncBounds = () => this.scheduleBoundsSync(retained);
      retained.resizeObserver = new ResizeObserver(retained.syncBounds);
      retained.resizeObserver.observe(host);
      window.addEventListener('resize', retained.syncBounds);
      window.addEventListener('scroll', retained.syncBounds, true);
      retained.boundsPollTimer = window.setInterval(retained.syncBounds, BOUNDS_POLL_INTERVAL_MS);
      this.mountResizeBridge(retained);
    }

    Object.assign(webview.style, {
      opacity: '1',
      pointerEvents: 'auto',
      position: 'fixed',
      zIndex: '',
    });
    if (retained) this.syncBounds(retained);
    return webview;
  }

  async detach(sessionId: string, host?: HTMLElement): Promise<void> {
    const retained = this.retained.get(sessionId);
    if (!retained) return;

    const webview = await retained.ready;
    if (host && retained.host !== host) return;

    this.stopBoundsSync(retained);
    retained.host = undefined;
    retained.lastUsedAt = Date.now();
    retained.lastBoundsKey = undefined;
    retained.visible = false;
    Object.assign(webview.style, PARKED_STYLE);
  }

  ensure(sessionId: string): Promise<BrowserWebviewElement> {
    const existing = this.retained.get(sessionId);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing.ready;
    }

    this.evictColdWebviews();

    const webview = document.createElement('webview') as BrowserWebviewElement;
    webview.dataset.browserSessionId = sessionId;
    webview.setAttribute('partition', BROWSER_PARTITION);
    const initialUrl = 'about:blank';
    webview.setAttribute('src', initialUrl);
    webview.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no,sandbox=yes');

    const ready = new Promise<BrowserWebviewElement>((resolve, reject) => {
      const onDestroyed = () => reject(new Error(`Browser webview was destroyed: ${sessionId}`));
      webview.addEventListener('destroyed', onDestroyed, { once: true });
      webview.addEventListener(
        'dom-ready',
        () => {
          webview.removeEventListener('destroyed', onDestroyed);
          // Electron dispatches `dom-ready` before the <webview> wrapper has
          // finished exposing its guest WebContents to getWebContentsId().
          // Leave the event stack before registering the guest with main.
          window.setTimeout(() => {
            void this.activate(sessionId, webview).then(() => resolve(webview), reject);
          }, 0);
        },
        { once: true },
      );
    });

    const retained: RetainedWebview = {
      lastUsedAt: Date.now(),
      ready,
      sessionId,
      visible: false,
      webview,
    };
    this.retained.set(sessionId, retained);
    getHiddenHost().append(webview);
    Object.assign(webview.style, PARKED_STYLE);

    return ready;
  }

  /** Close a page for good: its guest is destroyed, which also unregisters it in main. */
  release(sessionId: string): void {
    const retained = this.retained.get(sessionId);
    if (!retained) return;

    this.stopBoundsSync(retained);
    this.retained.delete(sessionId);
    retained.webview.remove();
  }

  /** Keep a background guest out of LRU eviction while an agent is driving it. */
  touch(sessionId: string): void {
    const retained = this.retained.get(sessionId);
    if (retained) retained.lastUsedAt = Date.now();
  }

  private async activate(sessionId: string, webview: BrowserWebviewElement): Promise<void> {
    const result = await ensureElectronIpc().browserSidebar.registerWebview({
      sessionId,
      webContentsId: webview.getWebContentsId(),
    });
    if (!result.success) throw new Error(result.error || 'Failed to register browser webview');
  }

  private reportPanelSize(retained: RetainedWebview, bounds: DOMRect): void {
    const height = Math.round(bounds.height);
    const width = Math.round(bounds.width);
    const sizeKey = `${width}x${height}`;
    if (retained.lastPanelSizeKey === sizeKey) return;
    retained.lastPanelSizeKey = sizeKey;
    ensureElectronIpc()
      .browserControl.reportPanelSize({ height, sessionId: retained.sessionId, width })
      .catch(() => {});
  }

  private scheduleBoundsSync(retained: RetainedWebview): void {
    if (retained.boundsFrame !== undefined) return;
    retained.boundsFrame = window.requestAnimationFrame(() => {
      retained.boundsFrame = undefined;
      this.syncBounds(retained);
    });
  }

  private stopBoundsSync(retained: RetainedWebview): void {
    retained.restoreInteraction?.();
    retained.restoreInteraction = undefined;
    retained.interactionBridge?.remove();
    retained.interactionBridge = undefined;
    retained.resizeObserver?.disconnect();
    retained.resizeObserver = undefined;
    if (retained.boundsPollTimer !== undefined) {
      window.clearInterval(retained.boundsPollTimer);
      retained.boundsPollTimer = undefined;
    }
    if (retained.syncBounds) {
      window.removeEventListener('resize', retained.syncBounds);
      window.removeEventListener('scroll', retained.syncBounds, true);
    }
    retained.syncBounds = undefined;
    if (retained.boundsFrame !== undefined) {
      window.cancelAnimationFrame(retained.boundsFrame);
      retained.boundsFrame = undefined;
    }
  }

  private syncBounds(retained: RetainedWebview): void {
    if (!retained.visible || !retained.host) return;
    const bounds = retained.host.getBoundingClientRect();
    const clippedByAncestor = this.isClippedByCollapsedAncestor(retained.host);
    const boundsKey = `${clippedByAncestor},${bounds.left},${bounds.top},${bounds.width},${bounds.height}`;
    if (retained.lastBoundsKey === boundsKey) return;
    retained.lastBoundsKey = boundsKey;

    // The draggable panel keeps its fixed-width child mounted while its clipping
    // ancestor collapses to zero. Checking the host alone therefore misses the
    // closed state and leaves the guest's last compositor frame on screen.
    if (clippedByAncestor || bounds.width <= 0 || bounds.height <= 0) {
      Object.assign(retained.webview.style, PARKED_STYLE);
      if (retained.interactionBridge) {
        retained.interactionBridge.style.pointerEvents = 'none';
        retained.interactionBridge.style.visibility = 'hidden';
      }
      return;
    }

    Object.assign(retained.webview.style, {
      height: `${bounds.height}px`,
      left: `${bounds.left}px`,
      opacity: '1',
      top: `${bounds.top}px`,
      width: `${bounds.width}px`,
    });
    this.reportPanelSize(retained, bounds);
    if (!retained.restoreInteraction) retained.webview.style.pointerEvents = 'auto';
    if (retained.interactionBridge) {
      const isRtl = getComputedStyle(retained.host).direction === 'rtl';
      const bridgeLeft = isRtl ? bounds.right - RESIZE_BRIDGE_WIDTH / 2 : bounds.left - 5;
      Object.assign(retained.interactionBridge.style, {
        height: `${bounds.height}px`,
        left: `${bridgeLeft}px`,
        visibility: 'visible',
        top: `${bounds.top}px`,
      });
      if (!retained.restoreInteraction) retained.interactionBridge.style.pointerEvents = 'auto';
    }
  }

  private isClippedByCollapsedAncestor(host: HTMLElement): boolean {
    let element = host.parentElement;
    while (element && element !== document.body) {
      const bounds = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (
        (bounds.width <= 0 && style.overflowX !== 'visible') ||
        (bounds.height <= 0 && style.overflowY !== 'visible')
      ) {
        return true;
      }
      element = element.parentElement;
    }
    return false;
  }

  private mountResizeBridge(retained: RetainedWebview): void {
    const overlayHost = getHiddenHost().parentElement;
    if (!overlayHost) return;

    const bridge = document.createElement('div');
    bridge.setAttribute('aria-hidden', 'true');
    bridge.dataset.browserResizeBridge = 'true';
    Object.assign(bridge.style, {
      cursor: 'col-resize',
      pointerEvents: 'auto',
      position: 'fixed',
      width: `${RESIZE_BRIDGE_WIDTH}px`,
      zIndex: '1',
    });

    // The guest swallows every pointer event over its bounds, so an edge drag has
    // to be replayed onto the panel's own resize handle. The handle drags on
    // pointer events and reads its origin from the first `pointerdown`, so a bare
    // `mousedown` starts nothing -- the whole gesture is forwarded instead.
    const PointerEventCtor = (
      typeof PointerEvent === 'undefined' ? MouseEvent : PointerEvent
    ) as typeof MouseEvent;

    // `replay` dispatches a bubbling event on the handle, which reaches this same
    // capture listener on the way back up to `window`. Re-entrancy is cut here:
    // without it the first forwarded move re-dispatches itself from inside its
    // own dispatch until the stack overflows and the panel never resizes.
    let replaying = false;

    const replay = (handle: HTMLElement, type: string, source: PointerEvent) => {
      if (replaying) return;

      replaying = true;
      try {
        handle.dispatchEvent(
          new PointerEventCtor(type, {
            bubbles: true,
            button: source.button,
            buttons: source.buttons,
            cancelable: true,
            clientX: source.clientX,
            clientY: source.clientY,
            composed: true,
          }),
        );
      } finally {
        replaying = false;
      }
    };

    let stopForwarding: (() => void) | undefined;

    const restoreInteraction = () => {
      window.removeEventListener('blur', restoreInteraction);
      window.removeEventListener('pointerup', restoreInteraction, true);
      stopForwarding?.();
      stopForwarding = undefined;
      retained.restoreInteraction = undefined;
      bridge.style.pointerEvents = 'auto';
      if (retained.visible && retained.webview.style.opacity === '1') {
        retained.webview.style.pointerEvents = 'auto';
      }
    };

    bridge.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();

      retained.webview.style.pointerEvents = 'none';
      bridge.style.pointerEvents = 'none';
      retained.restoreInteraction = restoreInteraction;

      const resizeHandle = retained.host
        ?.closest(PANEL_SELECTOR)
        ?.querySelector<HTMLElement>(RESIZE_HANDLE_SELECTOR);
      if (!resizeHandle) {
        restoreInteraction();
        return;
      }

      // Registered before the restore listeners so the final `pointerup` still
      // reaches the handle before the bridge lets go of the pointer.
      const forward = (moveEvent: PointerEvent) => replay(resizeHandle, moveEvent.type, moveEvent);
      window.addEventListener('pointermove', forward, true);
      window.addEventListener('pointerup', forward, true);
      window.addEventListener('pointercancel', forward, true);
      stopForwarding = () => {
        window.removeEventListener('pointermove', forward, true);
        window.removeEventListener('pointerup', forward, true);
        window.removeEventListener('pointercancel', forward, true);
      };

      window.addEventListener('blur', restoreInteraction, { once: true });
      window.addEventListener('pointerup', restoreInteraction, { capture: true, once: true });

      replay(resizeHandle, 'pointerdown', event);
    });

    overlayHost.append(bridge);
    retained.interactionBridge = bridge;
  }

  private evictColdWebviews(): void {
    if (this.retained.size < MAX_RETAINED_BROWSER_WEBVIEWS) return;

    const evictionCutoff = Date.now() - RETAINED_IN_USE_GRACE_MS;
    const candidate = [...this.retained.entries()]
      .filter(([, retained]) => !retained.visible && retained.lastUsedAt < evictionCutoff)
      .sort(([, a], [, b]) => a.lastUsedAt - b.lastUsedAt)[0];
    if (!candidate) return;

    this.release(candidate[0]);
  }
}

export const browserWebviewRegistry = new BrowserWebviewRegistry();
