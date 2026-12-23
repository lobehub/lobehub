interface GatewayDeviceInfo {
  deviceId?: string;
}

// Desktop-only state the shared stores read while resolving a working
// directory; workbench is a web build with no gateway device, so every reader
// takes its web branch.
const emptyState = {
  gatewayDeviceInfo: undefined as GatewayDeviceInfo | undefined,
  // No desktop identity in workbench, so no topic pin is ever written from here.
  resolveGatewayDeviceId: async (): Promise<string | undefined> => undefined,
};

// Renderable stand-in, not a throwing proxy: shared components call the hook
// while rendering and must see "desktop features off", not a crash.
export const useElectronStore = <T = unknown>(selector?: (state: typeof emptyState) => T): T =>
  selector ? selector(emptyState) : (emptyState as T);

useElectronStore.getState = () => emptyState;

export const getElectronStoreState = () => emptyState;
