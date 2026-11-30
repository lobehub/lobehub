import { chromium } from 'playwright';

const out = process.argv[2];
const browser = await chromium.launch({
  headless: true,
  executablePath: '/root/.cache/pw-manual/chrome-linux/chrome',
});
const context = await browser.newContext({
  storageState: '/root/lobehub/.records/s4/admin-state.json',
  viewport: { width: 1440, height: 1100 },
  locale: 'zh-CN',
});
const page = await context.newPage();
page.setDefaultTimeout(240000);
await page.goto('http://localhost:29514/admin/devices', { waitUntil: 'commit', timeout: 300000 });
await page.waitForFunction(() => document.body.innerText.includes('设备'), undefined, { timeout: 300000 });
await page.waitForTimeout(3000);
const tab = page.getByText('工作空间', { exact: true }).first();
await tab.click().catch(() => {});
await page.waitForTimeout(6000);
await page.screenshot({ path: out, fullPage: true });
console.log('URL', page.url());
console.log((await page.locator('body').innerText()).replace(/\n{2,}/g, '\n').slice(0, 1500));
await browser.close();
