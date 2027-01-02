import type { CreateServicesResult, IpcServiceConstructor, MergeIpcService } from '@/utils/ipc';

import AppLaunchCtr from './AppLaunchCtr';
import AuthCtr from './AuthCtr';
import AuvCtr from './AuvCtr';
import BinaryCtr from './BinaryCtr';
import BrowserControlCtr from './BrowserControlCtr';
import BrowserSidebarCtr from './BrowserSidebarCtr';
import BrowserWindowsCtr from './BrowserWindowsCtr';
import CliCtr from './CliCtr';
import CompletionSoundCtr from './CompletionSoundCtr';
import ConnectorOAuthCtr from './ConnectorOAuthCtr';
import DeviceSecurityCtr from './DeviceSecurityCtr';
import DevtoolsCtr from './DevtoolsCtr';
import GatewayConnectionCtr from './GatewayConnectionCtr';
import GitCtr from './GitCtr';
import HeterogeneousAgentCtr from './HeterogeneousAgentCtr';
import HeteroSessionCtr from './HeteroSessionCtr';
import ImessageBridgeCtr from './ImessageBridgeCtr';
import LocalDatabaseCtr from './LocalDatabaseCtr';
import LocalFileCtr from './LocalFileCtr';
import McpCtr from './McpCtr';
import McpInstallCtr from './McpInstallCtr';
import MenuController from './MenuCtr';
import NetworkProxyCtr from './NetworkProxyCtr';
import NotificationCtr from './NotificationCtr';
import OpenInAppCtr from './OpenInAppCtr';
import RemoteServerConfigCtr from './RemoteServerConfigCtr';
import RemoteServerSyncCtr from './RemoteServerSyncCtr';
import RendererOtaCtr from './RendererOtaCtr';
import ScreenCaptureCtr from './ScreenCaptureCtr';
import ShellCommandCtr from './ShellCommandCtr';
import ShortcutController from './ShortcutCtr';
import SkillSyncCtr from './SkillSyncCtr';
import StreamingCtr from './StreamingCtr';
import SystemController from './SystemCtr';
import TabPreviewCtr from './TabPreviewCtr';
import TerminalCtr from './TerminalCtr';
import TrayMenuCtr from './TrayMenuCtr';
import UpdaterCtr from './UpdaterCtr';
import WorkspaceCtr from './WorkspaceCtr';

export const controllerIpcConstructors = [
  HeterogeneousAgentCtr,
  HeteroSessionCtr,
  AppLaunchCtr,
  AuthCtr,
  AuvCtr,
  BrowserControlCtr,
  BrowserSidebarCtr,
  BrowserWindowsCtr,
  CliCtr,
  CompletionSoundCtr,
  ConnectorOAuthCtr,
  DeviceSecurityCtr,
  DevtoolsCtr,
  GatewayConnectionCtr,
  GitCtr,
  LocalDatabaseCtr,
  LocalFileCtr,
  ImessageBridgeCtr,
  McpCtr,
  McpInstallCtr,
  MenuController,
  NetworkProxyCtr,
  NotificationCtr,
  RendererOtaCtr,
  OpenInAppCtr,
  RemoteServerConfigCtr,
  RemoteServerSyncCtr,
  ScreenCaptureCtr,
  ShellCommandCtr,
  ShortcutController,
  SkillSyncCtr,
  StreamingCtr,
  SystemController,
  TabPreviewCtr,
  TerminalCtr,
  BinaryCtr,
  TrayMenuCtr,
  UpdaterCtr,
  WorkspaceCtr,
] as const satisfies readonly IpcServiceConstructor[];

type DesktopControllerIpcConstructors = typeof controllerIpcConstructors;
type DesktopControllerServices = CreateServicesResult<DesktopControllerIpcConstructors>;
export type DesktopIpcServices = MergeIpcService<DesktopControllerServices>;
