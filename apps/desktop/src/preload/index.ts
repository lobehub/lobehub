import { ipcRenderer } from 'electron';

import { setupBackgroundAnimations } from './backgroundAnimations';
import { setupBootProfiler } from './bootProfiler';
import { setupElectronApi } from './electronApi';
import { reportLoadingScreenPainted } from './loadingScreenPainted';
import { setupRouteInterceptors } from './routeInterceptor';
import { handOverStreamViewerPort } from './streamViewerPort';

const setupPreload = () => {
  setupBootProfiler();
  setupBackgroundAnimations();
  reportLoadingScreenPainted();
  setupElectronApi();
  // A stream viewer window's MessagePort to its host process waits here until the page asks.
  handOverStreamViewerPort(ipcRenderer, window);

  // Setup route interception logic
  window.addEventListener('DOMContentLoaded', () => {
    // Setup client-side route interceptor
    setupRouteInterceptors();
  });
};

setupPreload();
