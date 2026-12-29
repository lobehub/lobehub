import type { ACPBroadcastEvents } from './acp';
import type { BrowserSidebarBroadcastEvents } from './browserSidebar';
import type { GatewayConnectionBroadcastEvents } from './gatewayConnection';
import type { HeterogeneousAgentBroadcastEvents } from './heterogeneousAgent';
import type { HeteroSessionSyncBroadcastEvents } from './heteroSessionSync';
import type { NavigationBroadcastEvents } from './navigation';
import type { ProtocolBroadcastEvents } from './protocol';
import type { RemoteServerBroadcastEvents } from './remoteServer';
import type { ScreenCaptureBroadcastEvents } from './screenCapture';
import type { ShellCommandBroadcastEvents } from './shellCommand';
import type { SkillSyncBroadcastEvents } from './skillSync';
import type { StreamingBroadcastEvents } from './streaming';
import type { SystemBroadcastEvents } from './system';
import type { TerminalBroadcastEvents } from './terminal';
import type { TopicPopupBroadcastEvents } from './topicPopup';
import type { UpdateBroadcastEvents } from './update';
import type { ZoomBroadcastEvents } from './zoom';

/**
 * main -> render broadcast events
 */

export interface MainBroadcastEvents
  extends
    ACPBroadcastEvents,
    UpdateBroadcastEvents,
    BrowserSidebarBroadcastEvents,
    GatewayConnectionBroadcastEvents,
    HeterogeneousAgentBroadcastEvents,
    HeteroSessionSyncBroadcastEvents,
    NavigationBroadcastEvents,
    RemoteServerBroadcastEvents,
    ScreenCaptureBroadcastEvents,
    ShellCommandBroadcastEvents,
    SkillSyncBroadcastEvents,
    StreamingBroadcastEvents,
    SystemBroadcastEvents,
    TerminalBroadcastEvents,
    TopicPopupBroadcastEvents,
    ZoomBroadcastEvents,
    ProtocolBroadcastEvents {}

export type MainBroadcastEventKey = keyof MainBroadcastEvents;

export type MainBroadcastParams<T extends MainBroadcastEventKey> = Parameters<
  MainBroadcastEvents[T]
>[0];

export type {
  GatewayConnectionError,
  GatewayConnectionErrorCode,
  GatewayConnectionState,
  GatewayConnectionStatus,
  GatewayConnectResult,
  GatewayEndpointInfo,
  GatewayEndpointSource,
} from './gatewayConnection';
export type {
  DetectAppsResult,
  DetectedApp,
  OpenInAppId,
  OpenInAppParams,
  OpenInAppResult,
} from './openInApp';
export type {
  AuthorizationPhase,
  AuthorizationProgress,
  MarketAuthorizationParams,
} from './remoteServer';
export type { OverlayDispatchMessagePayload } from './screenCapture';
export type { ShellCommandSettledPayload } from './shellCommand';
export type { OpenSettingsWindowOptions } from './windows';
