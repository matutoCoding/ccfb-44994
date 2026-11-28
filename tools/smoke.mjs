// Browser smoke test: drive every page, capture console errors, screenshot each.
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { mkdirSync } from 'node:fs';

const outDir = new URL('../artifacts/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
mkdirSync(outDir, { recursive: true });

const PORT = 5200 + Math.floor(Math.random() * 300);
const server = await createServer({ server: { port: PORT, strictPort: true }, logLevel: 'error' });
await server.listen();
const base = 'http://localhost:' + PORT;
// Always tear the server down, even if a locator throws.
const shutdown = async (code = 0) => {
  try { await browserRef?.close(); } catch {}
  try { await server.close(); } catch {}
  process.exit(code);
};
process.on('uncaughtException', (e) => { console.error('SMOKE FAILED:', e.message); void shutdown(1); });
process.on('unhandledRejection', (e) => { console.error('SMOKE FAILED:', e?.message ?? e); void shutdown(1); });
let browserRef = null;

const browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() => chromium.launch({ headless: true }));
browserRef = browser;
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push('console: ' + m.text());
  if (m.type() === 'warning') errors.push('warn: ' + m.text());
});
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('requestfailed', (r) => errors.push('reqfail: ' + r.url()));
page.on('response', (r) => { if (r.status() >= 400) errors.push('http' + r.status() + ': ' + r.url()); });

const shot = async (name) => {
  await page.screenshot({ path: outDir + name, fullPage: false });
  console.log('shot', name);
};

await page.goto(base, { waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await shot('01-projects.png');

// open the lancet demo via the new-project dialog
await page.getByText('新建花窗', { exact: true }).click();
await page.waitForTimeout(300);
await shot('02-new-dialog.png');
await page.getByText('尖拱窗（示例：圣米迦勒教堂北窗）').click();
await page.waitForTimeout(2500);
await shot('03-lead.png');

const navText = await page.locator('.nav').innerText();
console.log('NAV:', navText.replace(/\n/g, ' | '));

// auto-assign glass so the design has colour
await page.getByText('选玻璃', { exact: true }).click();
await page.waitForTimeout(700);
// click the auto-palette tool
const auto = page.locator('.toolbar .tool').nth(1);
await auto.click().catch(() => {});
await page.waitForTimeout(900);
await shot('04-glass.png');

// trace page + load sample photo
await page.getByText('照片描图', { exact: true }).click();
await page.waitForTimeout(600);
await shot('05-trace-empty.png');
await page.getByText('使用示例照片', { exact: true }).click();
await page.waitForTimeout(1800);
await shot('06-trace-photo.png');
// apply perspective correction
await page.locator('.toolbar .tool').nth(3).click().catch(() => {});
await page.waitForTimeout(1200);
await shot('07-trace-corrected.png');

// preview
await page.getByText('透光预览', { exact: true }).click();
await page.waitForTimeout(2500);
await shot('08-preview.png');
// switch to dusk
await page.getByRole('button', { name: '傍晚' }).first().click();
await page.waitForTimeout(1400);
await shot('09-preview-dusk.png');
await page.getByRole('button', { name: '阴天' }).first().click();
await page.waitForTimeout(1200);
await shot('10-preview-overcast.png');
// exterior
await page.getByRole('button', { name: '室外看' }).first().click();
await page.waitForTimeout(1400);
await shot('11-preview-exterior.png');
await page.getByRole('button', { name: '室内看' }).first().click();
await page.waitForTimeout(800);

// order
await page.getByText('下料单', { exact: true }).click();
await page.waitForTimeout(900);
await shot('12-order.png');

// repair
await page.getByText('修补', { exact: true }).click();
await page.waitForTimeout(700);
await shot('13-repair.png');

// back to lead, then the rose demo from the projects page
await page.getByText('项目', { exact: true }).click();
await page.waitForTimeout(600);
await shot('14-projects-with-one.png');
await page.getByText('新建花窗', { exact: true }).click();
await page.waitForTimeout(300);
await page.getByText('玫瑰窗（示例：圣米迦勒教堂西窗）').click();
await page.waitForTimeout(3000);
await shot('15-rose-lead.png');
await page.getByText('透光预览', { exact: true }).click();
await page.waitForTimeout(2500);
await shot('16-rose-preview.png');

console.log('\nERRORS:', errors.length ? JSON.stringify(errors, null, 1) : 'none');
await shutdown(0);
