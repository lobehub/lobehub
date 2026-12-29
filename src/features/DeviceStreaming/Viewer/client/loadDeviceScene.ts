export const loadDeviceScene = () => import('./deviceScene');

/** Fetches Three.js while the pointer is on its way to the button; a failure shows on the click. */
export const preloadDeviceScene = () => {
  loadDeviceScene().catch(() => {});
};
