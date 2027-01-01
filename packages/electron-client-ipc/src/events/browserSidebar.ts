import type { BrowserGatewayToolCallPayload } from '../types/browserControl';
import type { BrowserSidebarOpenTabRequest, BrowserSidebarState } from '../types/browserSidebar';

export interface BrowserSidebarBroadcastEvents {
  browserSidebarGatewayToolCall: (data: BrowserGatewayToolCallPayload) => void;
  /**
   * A page asked for a new window (`target=_blank`, `window.open`). Sent only to
   * the renderer hosting that page, which owns the tab list and the webviews.
   */
  browserSidebarOpenTabRequested: (data: BrowserSidebarOpenTabRequest) => void;
  browserSidebarStateChanged: (data: BrowserSidebarState) => void;
}
