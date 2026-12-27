import { BrowserApiName } from '../../types';
import PageAction from './PageAction';
import { PageDump } from './PageDump';
import Screenshot from './Screenshot';

/**
 * Browser Tool Render Components Registry — keyed by api name.
 */
export const BrowserRenders = {
  [BrowserApiName.click]: PageAction,
  [BrowserApiName.closeTab]: PageAction,
  [BrowserApiName.fill]: PageAction,
  [BrowserApiName.listTabs]: PageDump,
  [BrowserApiName.navigate]: PageAction,
  [BrowserApiName.press]: PageAction,
  [BrowserApiName.readPage]: PageDump,
  [BrowserApiName.screenshot]: Screenshot,
  [BrowserApiName.scroll]: PageAction,
  [BrowserApiName.setViewport]: PageAction,
  [BrowserApiName.snapshot]: PageDump,
  [BrowserApiName.switchTab]: PageAction,
};

export { PageAction, PageDump, Screenshot };
